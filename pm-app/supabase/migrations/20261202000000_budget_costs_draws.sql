-- Budgets you can edit directly, actual costs, draws, and job facts used by
-- the bid helper. Built for in-house jobs (no client) as well as client jobs.

-- ---------------------------------------------------------------------------
-- Job facts for price-per-square-foot comparisons
-- ---------------------------------------------------------------------------

alter table public.projects
  add column square_feet numeric(12,2) check (square_feet is null or square_feet > 0),
  add column units int check (units is null or units > 0),
  add column project_type text,
  add column lender text,
  add column use_for_pricing boolean not null default false,
  -- Which numbers the bid helper uses for this job: actual costs (finished
  -- jobs) or the budget (jobs still running).
  add column pricing_basis text not null default 'actual' check (pricing_basis in ('actual', 'budget'));

-- ---------------------------------------------------------------------------
-- Budget lines: may now be typed in directly or imported, not only created
-- by signing an estimate. Committed = signed contracts and purchase orders.
-- ---------------------------------------------------------------------------

alter table public.budget_lines
  add column committed_cost numeric(12,2) not null default 0,
  add column category text,
  add column sort int not null default 0,
  add column source text not null default 'estimate'
    check (source in ('estimate', 'manual', 'import'));

-- ---------------------------------------------------------------------------
-- Actual costs (bills, receipts, imported ledger rows)
-- ---------------------------------------------------------------------------

create table public.cost_entries (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  budget_line_id uuid references public.budget_lines(id) on delete set null,
  entry_date date,
  vendor text,
  invoice_no text,
  description text,
  -- Budget category this cost belongs to (used when there is no budget line yet).
  category text,
  account text,
  amount numeric(12,2) not null,
  source text not null default 'manual' check (source in ('manual', 'yardi_job_cost', 'yardi_payee_ledger')),
  import_batch uuid,
  created_at timestamptz not null default now()
);
create index cost_entries_project_idx on public.cost_entries (project_id, entry_date);
create index cost_entries_line_idx on public.cost_entries (budget_line_id);

-- Remembers which budget category a vendor's bills usually belong to, so the
-- next import files them automatically.
create table public.vendor_categories (
  vendor text primary key,
  category text not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Draws: requests for money against the budget, from a construction lender
-- or from a client. Each draw line says how much is requested per budget line.
-- ---------------------------------------------------------------------------

create type public.draw_status as enum ('draft', 'submitted', 'funded', 'void');

create table public.draws (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  number int not null,
  draw_date date not null default current_date,
  period_end date,
  status public.draw_status not null default 'draft',
  payer text,
  retainage_pct numeric(5,2) not null default 0 check (retainage_pct >= 0 and retainage_pct < 100),
  submitted_at timestamptz,
  funded_amount numeric(12,2),
  funded_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, number)
);

create table public.draw_lines (
  id uuid primary key default gen_random_uuid(),
  draw_id uuid not null references public.draws(id) on delete cascade,
  budget_line_id uuid not null references public.budget_lines(id) on delete cascade,
  amount numeric(12,2) not null default 0,
  unique (draw_id, budget_line_id)
);

create function public.set_draw_number() returns trigger
language plpgsql as $$
begin
  if new.number is null then
    select coalesce(max(number), 0) + 1 into new.number from public.draws where project_id = new.project_id;
  end if;
  return new;
end;
$$;
create trigger draws_number before insert on public.draws
  for each row execute function public.set_draw_number();
create trigger draws_touch before update on public.draws
  for each row execute function public.touch_updated_at();

-- Only a draft draw's amounts can change; submitted and funded draws are the record.
create function public.guard_draw_lines() returns trigger
language plpgsql as $$
declare
  v_status public.draw_status;
begin
  select status into v_status from public.draws where id = coalesce(new.draw_id, old.draw_id);
  if v_status is not null and v_status <> 'draft' then
    raise exception 'This draw was submitted. Move it back to draft to change amounts.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger draw_lines_guard before insert or update or delete on public.draw_lines
  for each row execute function public.guard_draw_lines();

-- ---------------------------------------------------------------------------
-- In-house jobs: adopt an estimate as the budget with no client signature.
-- ---------------------------------------------------------------------------

create function public.approve_estimate_internal(p_estimate_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_est public.estimates;
  v_name text;
begin
  if not public.is_staff() then
    raise exception 'Estimate not found';
  end if;
  select * into v_est from public.estimates where id = p_estimate_id;
  if not found then
    raise exception 'Estimate not found';
  end if;
  if v_est.status = 'draft' then
    update public.estimates set status = 'sent', sent_at = now() where id = p_estimate_id;
  end if;
  select coalesce(full_name, email) into v_name from public.profiles where id = auth.uid();
  return public.sign_estimate(p_estimate_id, coalesce(v_name, 'Staff') || ' (approved in house)', '{}', null, null);
end;
$$;
revoke execute on function public.approve_estimate_internal(uuid) from public, anon;
grant execute on function public.approve_estimate_internal(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security: budgets, costs and draws are staff-only for now.
-- ---------------------------------------------------------------------------

alter table public.cost_entries enable row level security;
alter table public.vendor_categories enable row level security;
alter table public.draws enable row level security;
alter table public.draw_lines enable row level security;

create policy cost_entries_staff on public.cost_entries for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy vendor_categories_staff on public.vendor_categories for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy draws_staff on public.draws for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy draw_lines_staff on public.draw_lines for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
