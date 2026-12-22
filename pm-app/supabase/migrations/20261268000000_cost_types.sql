-- Cost types: each cost row can be moved to a cost type of its own, apart
-- from its category's (src/lib/cost-groups.ts). Blank = the category's type.
-- 'not_job_cost' keeps the row but leaves it out of every job total.
-- cost_entries keeps its staff-only policy (cost_entries_staff), which covers
-- the new column.
alter table public.cost_entries
  add column if not exists cost_type text
  check (cost_type in ('land', 'hard', 'soft', 'interest', 'loan_fees', 'insurance_taxes', 'site_running', 'not_job_cost'));

-- Whether a cost (or a budget line, with no cost_type) counts toward the job's
-- cost. The same rule as countsAsJobCost() in src/lib/cost-groups.ts: a type
-- picked for the row wins; otherwise only categories starting "After move-in"
-- are left out.
create or replace function public.cost_counts(p_category text, p_cost_type text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_cost_type is not null then p_cost_type <> 'not_job_cost'
    -- Leading tabs and line breaks too, like JavaScript's trim().
    else lower(regexp_replace(coalesce(p_category, ''), '^[[:space:]]+', '')) not like 'after move-in%'
  end;
$$;

create or replace view public.project_totals with (security_invoker = true) as
select p.id as project_id,
       coalesce((select sum(b.budgeted_cost) from public.budget_lines b
                  where b.project_id = p.id
                    and public.cost_counts(coalesce(nullif(b.category, ''), b.name), null)), 0) as budgeted,
       coalesce((select sum(c.amount) from public.cost_entries c
                  where c.project_id = p.id
                    and public.cost_counts(c.category, c.cost_type)), 0) as spent,
       (select max(d.log_date) from public.daily_logs d where d.project_id = p.id) as last_log
  from public.projects p;

revoke all on public.project_totals from public, anon;
grant select on public.project_totals to authenticated;
