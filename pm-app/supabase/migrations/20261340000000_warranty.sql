-- One-year warranty.
--   1. The subs' year starts the day the building is finished (substantial
--      completion). Its end is one year later unless another date is typed in.
--   2. When a building or a unit is sold, that buyer's year starts at closing,
--      so it can run past the subs' year. A building that's kept has no sales.
--   3. A warranty repair is a to-do of its own kind, so the to-do list, Today and
--      the sub's portal already show it and can check it off.
-- What a repair costs isn't kept here. Costs after move-in come from QuickBooks
-- and are already left out of what the job cost to build.
alter table public.projects add column if not exists warranty_start date;
alter table public.projects add column if not exists warranty_end date;

create table public.warranty_sales (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  unit text,          -- blank = the whole building
  buyer text,
  closed_on date not null,
  ends_on date,       -- blank = one year from closing
  created_at timestamptz not null default now()
);
create index warranty_sales_project_idx on public.warranty_sales (project_id, closed_on);
alter table public.warranty_sales enable row level security;
create policy warranty_sales_staff on public.warranty_sales for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

alter table public.todos drop constraint if exists todos_kind_check;
alter table public.todos add constraint todos_kind_check check (kind in ('todo', 'punch', 'warranty'));
-- The day the problem was reported: it decides whose year it falls in.
alter table public.todos add column if not exists reported_on date;
alter table public.todos add column if not exists warranty_sale_id uuid references public.warranty_sales(id) on delete set null;
