-- Change orders and client invoicing.

-- ---------------------------------------------------------------------------
-- Change orders. One change to a job: what it costs us (budget), what the
-- client pays (contract), and optionally a change to a sub's contract.
-- Clients approve their own; in-house jobs are approved by staff.
-- ---------------------------------------------------------------------------

create type public.co_status as enum ('draft', 'sent', 'approved', 'declined', 'void');

create table public.change_orders (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  number int,
  title text not null,
  description text,
  budget_line_id uuid references public.budget_lines(id) on delete set null,
  new_category text,
  cost_change numeric(12,2) not null default 0,
  price_change numeric(12,2) not null default 0,
  subcontract_id uuid references public.subcontracts(id) on delete set null,
  sub_change numeric(12,2) not null default 0,
  days_change int not null default 0,
  status public.co_status not null default 'draft',
  sent_at timestamptz,
  approved_at timestamptz,
  approved_by_name text,
  approved_in_house boolean not null default false,
  decline_reason text,
  invoiced_on uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, number)
);
create index change_orders_project_idx on public.change_orders (project_id);

create function public.set_co_number() returns trigger
language plpgsql as $$
begin
  if new.number is null then
    select coalesce(max(number), 0) + 1 into new.number from public.change_orders where project_id = new.project_id;
  end if;
  return new;
end;
$$;
create trigger change_orders_number before insert on public.change_orders
  for each row execute function public.set_co_number();
create trigger change_orders_touch before update on public.change_orders
  for each row execute function public.touch_updated_at();

-- Approved change orders are the record: no edits after approval.
create function public.guard_change_order() returns trigger
language plpgsql as $$
begin
  if old.status = 'approved' and current_user in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then
      raise exception 'An approved change order can''t be deleted. Make a new one to undo it.';
    end if;
    if new.title is distinct from old.title or new.cost_change is distinct from old.cost_change
       or new.price_change is distinct from old.price_change or new.sub_change is distinct from old.sub_change
       or new.status is distinct from old.status then
      raise exception 'An approved change order can''t be changed. Make a new one instead.';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;
create trigger change_orders_guard before update or delete on public.change_orders
  for each row execute function public.guard_change_order();

-- Approve: client (for their own sent change order) or staff (any).
create function public.approve_change_order(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
  v_project public.projects;
  v_staff boolean := public.is_staff();
  v_line uuid;
begin
  select * into v_co from public.change_orders where id = p_id for update;
  if not found then
    raise exception 'Change order not found';
  end if;
  select * into v_project from public.projects where id = v_co.project_id;
  if not v_staff and not (v_co.status = 'sent' and v_project.client_id is not null
                          and v_project.client_id = public.my_client_id()) then
    raise exception 'Change order not found';
  end if;
  if v_co.status not in ('draft', 'sent') then
    raise exception 'This change order is already %.', v_co.status;
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Type your name to approve.';
  end if;

  -- Budget: add to the chosen line, or start a new line.
  v_line := v_co.budget_line_id;
  if v_line is null and (v_co.cost_change <> 0 or v_co.price_change <> 0) then
    insert into public.budget_lines (project_id, name, category, budgeted_cost, price, source, sort)
    values (v_co.project_id, coalesce(nullif(trim(v_co.new_category), ''), v_co.title),
            coalesce(nullif(trim(v_co.new_category), ''), v_co.title), 0, 0, 'manual', 900)
    returning id into v_line;
  end if;
  if v_line is not null then
    update public.budget_lines
      set budgeted_cost = budgeted_cost + v_co.cost_change,
          price = price + v_co.price_change,
          committed_cost = committed_cost + v_co.sub_change
      where id = v_line;
  end if;
  if v_co.subcontract_id is not null and v_co.sub_change <> 0 then
    update public.subcontracts set amount = amount + v_co.sub_change where id = v_co.subcontract_id;
  end if;
  update public.projects
    set contract_price = coalesce(contract_price, 0) + v_co.price_change
    where id = v_co.project_id and (v_co.price_change <> 0 or contract_price is not null);

  update public.change_orders
    set status = 'approved', approved_at = now(), approved_by_name = trim(p_name),
        approved_in_house = v_staff, budget_line_id = v_line
    where id = p_id;
end;
$$;

create function public.decline_change_order(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
  v_client uuid;
begin
  select * into v_co from public.change_orders where id = p_id for update;
  select client_id into v_client from public.projects where id = v_co.project_id;
  if not found or not (public.is_staff() or (v_co.status = 'sent' and v_client = public.my_client_id())) then
    raise exception 'Change order not found';
  end if;
  if v_co.status not in ('draft', 'sent') then
    raise exception 'This change order is already %.', v_co.status;
  end if;
  update public.change_orders set status = 'declined', decline_reason = nullif(trim(p_reason), '') where id = p_id;
end;
$$;

-- What a client sees: price, never our cost or sub amounts.
create function public.client_change_orders()
returns table (id uuid, project_id uuid, number int, title text, description text, price_change numeric,
               days_change int, status public.co_status, sent_at timestamptz, approved_at timestamptz,
               approved_by_name text)
language sql stable security definer set search_path = public as $$
  select c.id, c.project_id, c.number, c.title, c.description, c.price_change, c.days_change, c.status,
         c.sent_at, c.approved_at, c.approved_by_name
  from public.change_orders c join public.projects p on p.id = c.project_id
  where p.client_id is not null and p.client_id = public.my_client_id() and c.status <> 'draft'
  order by c.number
$$;

-- ---------------------------------------------------------------------------
-- Client invoices and payments
-- ---------------------------------------------------------------------------

create type public.invoice_status as enum ('draft', 'sent', 'paid', 'void');

create table public.client_invoices (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  number int,
  invoice_date date not null default current_date,
  due_date date,
  status public.invoice_status not null default 'draft',
  notes text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, number)
);
create trigger client_invoices_touch before update on public.client_invoices
  for each row execute function public.touch_updated_at();

create function public.set_invoice_number() returns trigger
language plpgsql as $$
begin
  if new.number is null then
    select coalesce(max(number), 0) + 1 into new.number from public.client_invoices where project_id = new.project_id;
  end if;
  return new;
end;
$$;
create trigger client_invoices_number before insert on public.client_invoices
  for each row execute function public.set_invoice_number();

create table public.client_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.client_invoices(id) on delete cascade,
  description text not null,
  amount numeric(12,2) not null,
  change_order_id uuid references public.change_orders(id) on delete set null,
  sort int not null default 0
);
create index client_invoice_lines_invoice_idx on public.client_invoice_lines (invoice_id);

create table public.client_payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.client_invoices(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  paid_date date not null default current_date,
  method text,
  reference text,
  created_at timestamptz not null default now()
);

-- Lines of a sent or paid invoice are the record.
create function public.guard_invoice_lines() returns trigger
language plpgsql as $$
declare
  v_status public.invoice_status;
begin
  select status into v_status from public.client_invoices where id = coalesce(new.invoice_id, old.invoice_id);
  if v_status is not null and v_status <> 'draft' then
    raise exception 'This invoice was sent. Move it back to draft to change lines.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger client_invoice_lines_guard before insert or update or delete on public.client_invoice_lines
  for each row execute function public.guard_invoice_lines();

-- A payment that covers the invoice marks it paid.
create function public.after_client_payment() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_inv uuid := coalesce(new.invoice_id, old.invoice_id);
  v_total numeric;
  v_paid numeric;
begin
  select coalesce(sum(amount), 0) into v_total from public.client_invoice_lines where invoice_id = v_inv;
  select coalesce(sum(amount), 0) into v_paid from public.client_payments where invoice_id = v_inv;
  update public.client_invoices
    set status = case when v_paid >= v_total and v_total > 0 then 'paid'::public.invoice_status
                      when status = 'paid' then 'sent'::public.invoice_status else status end
    where id = v_inv and status <> 'void';
  return null;
end;
$$;
create trigger client_payments_after after insert or update or delete on public.client_payments
  for each row execute function public.after_client_payment();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.change_orders enable row level security;
alter table public.client_invoices enable row level security;
alter table public.client_invoice_lines enable row level security;
alter table public.client_payments enable row level security;

create policy change_orders_staff on public.change_orders for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

create policy client_invoices_staff on public.client_invoices for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy client_invoices_client on public.client_invoices for select to authenticated
  using (status <> 'draft' and exists (
    select 1 from public.projects p where p.id = client_invoices.project_id
      and p.client_id is not null and p.client_id = public.my_client_id()));

create policy client_invoice_lines_staff on public.client_invoice_lines for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy client_invoice_lines_client on public.client_invoice_lines for select to authenticated
  using (exists (select 1 from public.client_invoices i where i.id = client_invoice_lines.invoice_id));

create policy client_payments_staff on public.client_payments for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy client_payments_client on public.client_payments for select to authenticated
  using (exists (select 1 from public.client_invoices i where i.id = client_payments.invoice_id));

revoke execute on function public.approve_change_order(uuid, text) from public, anon;
revoke execute on function public.decline_change_order(uuid, text) from public, anon;
revoke execute on function public.client_change_orders() from public, anon;
grant execute on function public.approve_change_order(uuid, text) to authenticated;
grant execute on function public.decline_change_order(uuid, text) to authenticated;
grant execute on function public.client_change_orders() to authenticated;

-- How clients pay (shown on their invoices).
alter table public.company_settings
  add column payment_instructions text not null default 'Pay by check to the company address, or ask us for ACH details.';
