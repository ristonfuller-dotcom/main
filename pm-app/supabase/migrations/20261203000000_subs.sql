-- Subcontractors: scopes of work, bids, awards (subcontracts), sub invoices,
-- and a portal where each sub sees only their own scopes, bids and ledger.

-- ---------------------------------------------------------------------------
-- Subs and their logins
-- ---------------------------------------------------------------------------

create table public.subs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  trade text,
  contact_name text,
  email text,
  phone text,
  notes text,
  created_at timestamptz not null default now()
);
create unique index subs_email_key on public.subs (lower(email)) where email is not null;

alter table public.profiles add column sub_id uuid references public.subs(id) on delete set null;

create function public.my_sub_id() returns uuid
language sql stable security definer set search_path = public as $$
  select sub_id from public.profiles where id = auth.uid() and role = 'sub'
$$;

-- New logins: a matching client wins, then a matching sub, else pending.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_client uuid;
  v_sub uuid;
  v_role public.user_role;
begin
  select id into v_client from public.clients
    where email is not null and lower(email) = lower(new.email) limit 1;
  select id into v_sub from public.subs
    where email is not null and lower(email) = lower(new.email) limit 1;

  if not exists (select 1 from public.profiles where role = 'owner') then
    v_role := 'owner';
    v_client := null;
    v_sub := null;
  elsif v_client is not null then
    v_role := 'client';
    v_sub := null;
  elsif v_sub is not null then
    v_role := 'sub';
  else
    v_role := 'pending';
  end if;

  insert into public.profiles (id, email, role, client_id, sub_id)
  values (new.id, new.email, v_role, v_client, v_sub);
  return new;
end;
$$;

-- When a sub record gets an email that already has a pending login, link it.
create function public.link_sub_login() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null then
    update public.profiles
      set role = 'sub', sub_id = new.id
      where lower(email) = lower(new.email) and role = 'pending';
  end if;
  return new;
end;
$$;
create trigger subs_link_login
  after insert or update of email on public.subs
  for each row execute function public.link_sub_login();

create or replace function public.guard_profile_update() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.role is distinct from old.role or new.client_id is distinct from old.client_id
      or new.sub_id is distinct from old.sub_id or new.email is distinct from old.email)
     and current_user in ('authenticated', 'anon')
     and not public.is_owner() then
    raise exception 'Only the owner can change roles';
  end if;
  if old.role = 'owner' and new.role <> 'owner'
     and (select count(*) from public.profiles where role = 'owner') = 1 then
    raise exception 'There must be at least one owner';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Scopes of work, invitations and bids
-- ---------------------------------------------------------------------------

create type public.scope_status as enum ('draft', 'bidding', 'awarded', 'closed');
create type public.bid_status as enum ('submitted', 'awarded', 'not_selected', 'withdrawn');

create table public.scopes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  budget_line_id uuid references public.budget_lines(id) on delete set null,
  title text not null,
  description text,
  bid_due date,
  status public.scope_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index scopes_project_idx on public.scopes (project_id);
create trigger scopes_touch before update on public.scopes
  for each row execute function public.touch_updated_at();

create table public.scope_invites (
  scope_id uuid not null references public.scopes(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  invited_at timestamptz not null default now(),
  primary key (scope_id, sub_id)
);

create table public.sub_bids (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references public.scopes(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  amount numeric(12,2) not null check (amount >= 0),
  notes text,
  status public.bid_status not null default 'submitted',
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (scope_id, sub_id)
);
create trigger sub_bids_touch before update on public.sub_bids
  for each row execute function public.touch_updated_at();

-- An awarded bid becomes a subcontract: the amount the sub can bill against.
create table public.subcontracts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  scope_id uuid references public.scopes(id) on delete set null,
  sub_id uuid not null references public.subs(id) on delete restrict,
  budget_line_id uuid references public.budget_lines(id) on delete set null,
  title text not null,
  amount numeric(12,2) not null check (amount >= 0),
  created_at timestamptz not null default now()
);
create index subcontracts_sub_idx on public.subcontracts (sub_id);
create index subcontracts_project_idx on public.subcontracts (project_id);

-- ---------------------------------------------------------------------------
-- Sub invoices. Approving one records the cost on the job.
-- ---------------------------------------------------------------------------

create type public.sub_invoice_status as enum ('submitted', 'approved', 'paid', 'rejected');

alter table public.cost_entries drop constraint cost_entries_source_check;
alter table public.cost_entries add constraint cost_entries_source_check
  check (source in ('manual', 'yardi_job_cost', 'yardi_payee_ledger', 'sub_invoice'));

create table public.sub_invoices (
  id uuid primary key default gen_random_uuid(),
  subcontract_id uuid not null references public.subcontracts(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  invoice_no text,
  invoice_date date not null default current_date,
  amount numeric(12,2) not null check (amount > 0),
  description text,
  status public.sub_invoice_status not null default 'submitted',
  reject_reason text,
  cost_entry_id uuid references public.cost_entries(id) on delete set null,
  paid_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sub_invoices_sub_idx on public.sub_invoices (sub_id);
create index sub_invoices_contract_idx on public.sub_invoices (subcontract_id);
create trigger sub_invoices_touch before update on public.sub_invoices
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Actions
-- ---------------------------------------------------------------------------

-- Jobs a sub is involved in, with only the name and address (never prices).
create function public.sub_projects()
returns table (id uuid, name text, address text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.address from public.projects p
  where public.my_sub_id() is not null
    and (exists (select 1 from public.scopes s join public.scope_invites i on i.scope_id = s.id
                 where s.project_id = p.id and i.sub_id = public.my_sub_id() and s.status <> 'draft')
         or exists (select 1 from public.subcontracts c where c.project_id = p.id and c.sub_id = public.my_sub_id()))
$$;

-- A sub sends (or updates) their price for a scope they were invited to.
create function public.submit_bid(p_scope_id uuid, p_amount numeric, p_notes text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_sub uuid := public.my_sub_id();
  v_status public.scope_status;
  v_id uuid;
begin
  if v_sub is null or not exists (select 1 from public.scope_invites where scope_id = p_scope_id and sub_id = v_sub) then
    raise exception 'Scope not found';
  end if;
  select status into v_status from public.scopes where id = p_scope_id;
  if v_status <> 'bidding' then
    raise exception 'This scope is no longer taking bids.';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Enter your price.';
  end if;
  insert into public.sub_bids (scope_id, sub_id, amount, notes, status, submitted_at)
  values (p_scope_id, v_sub, round(p_amount, 2), nullif(trim(p_notes), ''), 'submitted', now())
  on conflict (scope_id, sub_id) do update
    set amount = excluded.amount, notes = excluded.notes, status = 'submitted', submitted_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Staff award a bid: it becomes a subcontract and counts as committed cost.
create function public.award_bid(p_bid_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_bid public.sub_bids;
  v_scope public.scopes;
  v_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Bid not found';
  end if;
  select * into v_bid from public.sub_bids where id = p_bid_id;
  if not found then
    raise exception 'Bid not found';
  end if;
  select * into v_scope from public.scopes where id = v_bid.scope_id for update;
  if v_scope.status = 'awarded' or v_scope.status = 'closed' then
    raise exception 'This scope was already awarded.';
  end if;
  update public.sub_bids set status = 'awarded' where id = p_bid_id;
  update public.sub_bids set status = 'not_selected' where scope_id = v_scope.id and id <> p_bid_id and status = 'submitted';
  update public.scopes set status = 'awarded' where id = v_scope.id;
  insert into public.subcontracts (project_id, scope_id, sub_id, budget_line_id, title, amount)
  values (v_scope.project_id, v_scope.id, v_bid.sub_id, v_scope.budget_line_id, v_scope.title, v_bid.amount)
  returning id into v_id;
  if v_scope.budget_line_id is not null then
    update public.budget_lines set committed_cost = committed_cost + v_bid.amount where id = v_scope.budget_line_id;
  end if;
  return v_id;
end;
$$;

-- A sub bills against their own subcontract, up to what is left on it.
create function public.submit_sub_invoice(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_billed numeric;
  v_id uuid;
begin
  select * into v_c from public.subcontracts where id = p_subcontract_id;
  if not found or (v_c.sub_id is distinct from public.my_sub_id() and not public.is_staff()) then
    raise exception 'Contract not found';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Enter the invoice amount.';
  end if;
  select coalesce(sum(amount), 0) into v_billed from public.sub_invoices
    where subcontract_id = v_c.id and status <> 'rejected';
  if v_billed + p_amount > v_c.amount then
    raise exception 'That is more than what is left on this contract (%). Ask for a change order first.',
      to_char(v_c.amount - v_billed, 'FM$999,999,990.00');
  end if;
  insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, description)
  values (v_c.id, v_c.sub_id, v_c.project_id, nullif(trim(p_invoice_no), ''), coalesce(p_invoice_date, current_date),
          round(p_amount, 2), nullif(trim(p_description), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- Staff approve a sub invoice: it is added to the job's actual costs.
create function public.approve_sub_invoice(p_invoice_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub text;
  v_cat text;
  v_cost uuid;
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status <> 'submitted' then
    raise exception 'Only a new invoice can be approved.';
  end if;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select name into v_sub from public.subs where id = v_inv.sub_id;
  select coalesce(category, name) into v_cat from public.budget_lines where id = v_c.budget_line_id;
  insert into public.cost_entries (project_id, budget_line_id, entry_date, vendor, invoice_no, description, category, amount, source)
  values (v_inv.project_id, v_c.budget_line_id, v_inv.invoice_date, v_sub, v_inv.invoice_no,
          coalesce(v_inv.description, v_c.title), coalesce(v_cat, v_c.title), v_inv.amount, 'sub_invoice')
  returning id into v_cost;
  update public.sub_invoices set status = 'approved', cost_entry_id = v_cost where id = p_invoice_id;
  return v_cost;
end;
$$;

-- Rejecting takes an approved invoice back out of job costs.
create function public.reject_sub_invoice(p_invoice_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status = 'paid' then
    raise exception 'This invoice was paid already.';
  end if;
  if v_inv.cost_entry_id is not null then
    delete from public.cost_entries where id = v_inv.cost_entry_id;
  end if;
  update public.sub_invoices
    set status = 'rejected', reject_reason = nullif(trim(p_reason), ''), cost_entry_id = null
    where id = p_invoice_id;
end;
$$;

revoke execute on function public.sub_projects() from public, anon;
revoke execute on function public.submit_bid(uuid, numeric, text) from public, anon;
revoke execute on function public.award_bid(uuid) from public, anon;
revoke execute on function public.submit_sub_invoice(uuid, text, date, numeric, text) from public, anon;
revoke execute on function public.approve_sub_invoice(uuid) from public, anon;
revoke execute on function public.reject_sub_invoice(uuid, text) from public, anon;
grant execute on function public.sub_projects() to authenticated;
grant execute on function public.submit_bid(uuid, numeric, text) to authenticated;
grant execute on function public.award_bid(uuid) to authenticated;
grant execute on function public.submit_sub_invoice(uuid, text, date, numeric, text) to authenticated;
grant execute on function public.approve_sub_invoice(uuid) to authenticated;
grant execute on function public.reject_sub_invoice(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security: staff see everything; a sub sees only their own rows.
-- Bids and invoices from a sub go through the functions above.
-- ---------------------------------------------------------------------------

alter table public.subs enable row level security;
alter table public.scopes enable row level security;
alter table public.scope_invites enable row level security;
alter table public.sub_bids enable row level security;
alter table public.subcontracts enable row level security;
alter table public.sub_invoices enable row level security;

create policy subs_staff on public.subs for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy subs_self on public.subs for select to authenticated
  using (id = public.my_sub_id());

create policy scopes_staff on public.scopes for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy scopes_sub on public.scopes for select to authenticated
  using (status <> 'draft' and exists (
    select 1 from public.scope_invites i where i.scope_id = scopes.id and i.sub_id = public.my_sub_id()));

create policy scope_invites_staff on public.scope_invites for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy scope_invites_sub on public.scope_invites for select to authenticated
  using (sub_id = public.my_sub_id());

create policy sub_bids_staff on public.sub_bids for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy sub_bids_sub on public.sub_bids for select to authenticated
  using (sub_id = public.my_sub_id());

create policy subcontracts_staff on public.subcontracts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy subcontracts_sub on public.subcontracts for select to authenticated
  using (sub_id = public.my_sub_id());

create policy sub_invoices_staff on public.sub_invoices for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy sub_invoices_sub on public.sub_invoices for select to authenticated
  using (sub_id = public.my_sub_id());
