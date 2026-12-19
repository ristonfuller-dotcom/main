-- Owner portal: what the building owner (a "client" in the database) gets.
--   1. Owner contract: one per job. Staff fill it in, send it, the owner reads
--      and signs it in the portal (typed name, time, IP and device kept).
--      Signed = wording locked, and the job's contract price is set.
--   2. Change orders signed in the portal also keep the IP and device.
--   3. Owner requests: the owner asks for a change; staff turn it into a
--      change order (or close it).
--   4. Files staff share with the owner (plans, photos, anything).
-- The owner never sees costs, sub names or sub prices.

-- ---------------------------------------------------------------------------
-- 1. Owner contract
-- ---------------------------------------------------------------------------
alter table public.company_settings
  add column owner_contract_terms text not null default
$terms$1. Payment. The Owner pays each progress invoice within the number of days stated above. Late amounts may stop the work until paid.
2. Changes. Any change to the work, price or schedule is made by a written change order signed by the Owner before the changed work starts.
3. Owner's part. The Owner gives the Contractor access to the site, and provides the land, permits and approvals listed as the Owner's in the scope.
4. Hidden conditions. Rock, water, bad soils or other conditions that could not be seen when this contract was signed are handled by change order.
5. Delays. The finish date moves by the time lost to weather, the Owner's changes or late payments, and other things outside the Contractor's control.
6. Warranty. The Contractor warrants its work against defects for one year from substantial completion. Manufacturer warranties pass to the Owner.
7. Insurance. The Contractor carries general liability and workers compensation insurance. The Owner carries property (builder's risk) insurance unless the scope says otherwise.
8. Disputes. The parties first try to settle any dispute by talking. This contract is governed by the laws of the State of Alaska.
9. Whole agreement. This contract, its scope, exclusions and signed change orders are the whole agreement.$terms$;

create table public.owner_contracts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null unique references public.projects(id) on delete cascade,
  kind text not null default 'fixed_price' check (kind in ('fixed_price', 'cost_plus', 'gmp')),
  -- Fixed price: the price. Cost plus: the estimated total (optional). GMP: the maximum.
  amount numeric(12,2) not null default 0 check (amount >= 0),
  fee_percent numeric(6,3) check (fee_percent is null or (fee_percent >= 0 and fee_percent < 100)),
  scope_of_work text,
  exclusions text,
  payment_terms text,
  start_date date,
  finish_date date,
  special_terms text,
  terms text,
  sent_at timestamptz,
  signed_at timestamptz,
  signed_name text,
  signed_how text check (signed_how in ('portal', 'paper')),
  signed_ip text,
  signed_user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint owner_contracts_dates_check check (finish_date is null or start_date is null or finish_date >= start_date)
);

create function public.owner_contract_defaults() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.terms is null then
    new.terms := (select owner_contract_terms from public.company_settings limit 1);
  end if;
  return new;
end;
$$;
create trigger owner_contracts_defaults before insert on public.owner_contracts
  for each row execute function public.owner_contract_defaults();

-- Signed = locked. Changes after that go through change orders.
create function public.owner_contract_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.signed_at is not null and (
       new.kind is distinct from old.kind
    or new.amount is distinct from old.amount
    or new.fee_percent is distinct from old.fee_percent
    or new.scope_of_work is distinct from old.scope_of_work
    or new.exclusions is distinct from old.exclusions
    or new.payment_terms is distinct from old.payment_terms
    or new.start_date is distinct from old.start_date
    or new.finish_date is distinct from old.finish_date
    or new.special_terms is distinct from old.special_terms
    or new.terms is distinct from old.terms
    or new.sent_at is distinct from old.sent_at
    or new.signed_at is distinct from old.signed_at
    or new.signed_name is distinct from old.signed_name) then
    raise exception 'This contract is signed, so it is locked. Use a change order for changes.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger owner_contracts_lock before update on public.owner_contracts
  for each row execute function public.owner_contract_lock();

alter table public.owner_contracts enable row level security;
create policy owner_contracts_staff on public.owner_contracts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy owner_contracts_client on public.owner_contracts for select to authenticated
  using (sent_at is not null and exists (
    select 1 from public.projects p where p.id = owner_contracts.project_id
      and p.client_id is not null and p.client_id = public.my_client_id()));

-- The owner signs in the portal, or staff record a paper signature.
-- Either way the job's contract price becomes the contract amount plus
-- change orders already approved.
create function public.sign_owner_contract(p_id uuid, p_name text, p_ip text, p_user_agent text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_c public.owner_contracts;
  v_p public.projects;
  v_staff boolean := public.is_staff();
  v_cos numeric;
begin
  select * into v_c from public.owner_contracts where id = p_id for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  select * into v_p from public.projects where id = v_c.project_id;
  if not v_staff and not (v_c.sent_at is not null and v_p.client_id is not null and v_p.client_id = public.my_client_id()) then
    raise exception 'Contract not found';
  end if;
  if v_c.signed_at is not null then
    raise exception 'This contract is already signed.';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;

  update public.owner_contracts
     set signed_at = now(), signed_name = trim(p_name),
         signed_how = case when v_staff then 'paper' else 'portal' end,
         signed_ip = case when v_staff then null else left(p_ip, 100) end,
         signed_user_agent = case when v_staff then null else left(p_user_agent, 400) end,
         sent_at = coalesce(sent_at, now())
   where id = p_id;

  select coalesce(sum(price_change), 0) into v_cos
    from public.change_orders where project_id = v_c.project_id and status = 'approved';
  update public.projects
     set contract_price = case when v_c.amount > 0 then v_c.amount + v_cos else contract_price end,
         contract_type = case when v_c.kind = 'cost_plus' then 'cost_plus'::public.contract_type else 'fixed_price'::public.contract_type end,
         start_date = coalesce(start_date, v_c.start_date),
         target_date = coalesce(target_date, v_c.finish_date),
         status = case when status in ('lead', 'bidding') then 'signed'::public.project_status else status end
   where id = v_c.project_id;
end;
$$;
revoke execute on function public.sign_owner_contract(uuid, text, text, text) from public, anon;
grant execute on function public.sign_owner_contract(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Change orders signed in the portal keep the IP and device
-- ---------------------------------------------------------------------------
alter table public.change_orders
  add column approved_ip text,
  add column approved_user_agent text,
  add column owner_request_id uuid;

create function public.client_approve_change_order(p_id uuid, p_name text, p_ip text, p_user_agent text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.approve_change_order(p_id, p_name);
  update public.change_orders
     set approved_ip = left(p_ip, 100), approved_user_agent = left(p_user_agent, 400)
   where id = p_id;
end;
$$;
revoke execute on function public.client_approve_change_order(uuid, text, text, text) from public, anon;
grant execute on function public.client_approve_change_order(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Owner requests ("Ask for a change")
-- ---------------------------------------------------------------------------
create table public.owner_requests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (length(trim(title)) > 0),
  details text,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'done')),
  change_order_id uuid references public.change_orders(id) on delete set null,
  staff_note text
);
create index owner_requests_project_idx on public.owner_requests (project_id);
alter table public.change_orders
  add constraint change_orders_owner_request_fk foreign key (owner_request_id) references public.owner_requests(id) on delete set null;

alter table public.owner_requests enable row level security;
create policy owner_requests_staff on public.owner_requests for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy owner_requests_client_read on public.owner_requests for select to authenticated
  using (exists (select 1 from public.projects p where p.id = owner_requests.project_id
                   and p.client_id is not null and p.client_id = public.my_client_id()));
create policy owner_requests_client_add on public.owner_requests for insert to authenticated
  with check (created_by = auth.uid() and status = 'open' and change_order_id is null and staff_note is null
              and exists (select 1 from public.projects p where p.id = owner_requests.project_id
                            and p.client_id is not null and p.client_id = public.my_client_id()));

-- ---------------------------------------------------------------------------
-- 4. Files shared with the owner
-- ---------------------------------------------------------------------------
alter table public.documents add column shared_with_client boolean not null default false;
create policy documents_client_read on public.documents for select to authenticated
  using (shared_with_client and project_id is not null and exists (
    select 1 from public.projects p where p.id = documents.project_id
      and p.client_id is not null and p.client_id = public.my_client_id()));
