-- Draft bid packages from the plans: one row each time the owner has Claude read a
-- job's plans. The drafts wait in "result" until the owner ticks the trades to keep;
-- only then do they become draft bid packages. Rows are written by the server (as
-- admin); staff can read them, and may only mark which trades were turned into packages.

create table public.plan_reads (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  started_by uuid references auth.users(id) on delete set null,
  status text not null default 'reading' check (status in ('reading', 'ready', 'failed')),
  -- [{id, name}]: the plan files that were read, in the order Claude got them.
  files jsonb not null default '[]',
  -- What the plans gave: sheets, missing sheets, questions, and a draft per trade (src/lib/plan-scopes.ts).
  result jsonb,
  -- Trades already turned into packages from this reading.
  used text[] not null default '{}',
  error text,
  cost_cents numeric(10, 2),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index plan_reads_project_idx on public.plan_reads (project_id, created_at desc);
-- One reading at a time per job, so a double press can't pay twice.
create unique index plan_reads_one_at_a_time on public.plan_reads (project_id) where status = 'reading';

alter table public.plan_reads enable row level security;
create policy plan_reads_staff_read on public.plan_reads for select to authenticated using (public.is_staff());
create policy plan_reads_staff_mark on public.plan_reads for update to authenticated using (public.is_staff()) with check (public.is_staff());
revoke insert, update, delete on public.plan_reads from authenticated, anon;
grant select, update (used) on public.plan_reads to authenticated;
