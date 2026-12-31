-- Every cost recorded in QuickBooks (cards, checks, bills we didn't send, credits,
-- journal entries) comes into the job it's tagged to. The owner picks the first day,
-- so what was already imported from Yardi isn't counted again. Off until then.
alter table public.qbo_connection
  add column costs_from date,
  add column costs_pulled_at timestamptz,
  alter column expense_account set default 'Construction in progress';

-- Which QuickBooks line a cost is, so reading it again updates it instead of adding it twice.
alter table public.cost_entries add column qbo_key text unique;
alter table public.cost_entries drop constraint cost_entries_source_check;
alter table public.cost_entries add constraint cost_entries_source_check
  check (source in ('manual', 'yardi_job_cost', 'yardi_payee_ledger', 'sub_invoice', 'quickbooks'));

-- Costs in QuickBooks with no job on them, or a job name we don't have. Shown until
-- the job is picked in QuickBooks, or someone here says it isn't a job cost.
create table public.qbo_loose_costs (
  qbo_key text primary key,
  entry_date date,
  vendor text,
  account text,
  description text,
  amount numeric(12,2) not null,
  qbo_job text,
  not_job_cost boolean not null default false
);
alter table public.qbo_loose_costs enable row level security;
create policy qbo_loose_costs_staff on public.qbo_loose_costs for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
revoke all on public.qbo_loose_costs from anon;
grant select, update on public.qbo_loose_costs to authenticated;

-- Makes the QuickBooks costs here match the full list just read, all or nothing.
-- A cost type picked here stays. p_from must still be the start date that list was read for.
create function public.apply_qbo_costs(p_from date, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_added int;
  v_removed int;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can bring in costs from QuickBooks.';
  end if;
  perform 1 from public.qbo_connection where costs_from = p_from for update;
  if not found then
    raise exception 'The start date changed while reading QuickBooks. Try again.';
  end if;

  delete from public.cost_entries c
   where c.source = 'quickbooks'
     and not exists (select 1 from jsonb_array_elements(p_rows) r where r->>'key' = c.qbo_key and r->>'project_id' is not null);
  get diagnostics v_removed = row_count;
  select count(*) into v_added from jsonb_array_elements(p_rows) r
   where r->>'project_id' is not null and not exists (select 1 from public.cost_entries c where c.qbo_key = r->>'key');
  insert into public.cost_entries (qbo_key, project_id, budget_line_id, entry_date, vendor, invoice_no, description, category, account, amount, source)
  select r->>'key', (r->>'project_id')::uuid, (r->>'budget_line_id')::uuid, (r->>'date')::date, r->>'vendor', r->>'number',
         r->>'description', r->>'category', r->>'account', (r->>'amount')::numeric, 'quickbooks'
    from jsonb_array_elements(p_rows) r where r->>'project_id' is not null
  on conflict (qbo_key) do update set
    project_id = excluded.project_id, budget_line_id = excluded.budget_line_id, entry_date = excluded.entry_date,
    vendor = excluded.vendor, invoice_no = excluded.invoice_no, description = excluded.description,
    category = excluded.category, account = excluded.account, amount = excluded.amount;

  delete from public.qbo_loose_costs l
   where not exists (select 1 from jsonb_array_elements(p_rows) r where r->>'key' = l.qbo_key and r->>'project_id' is null);
  insert into public.qbo_loose_costs (qbo_key, entry_date, vendor, account, description, amount, qbo_job)
  select r->>'key', (r->>'date')::date, r->>'vendor', r->>'account', r->>'description', (r->>'amount')::numeric, r->>'qbo_job'
    from jsonb_array_elements(p_rows) r where r->>'project_id' is null
  on conflict (qbo_key) do update set
    entry_date = excluded.entry_date, vendor = excluded.vendor, account = excluded.account,
    description = excluded.description, amount = excluded.amount, qbo_job = excluded.qbo_job;

  update public.qbo_connection set costs_pulled_at = now();
  return jsonb_build_object('added', v_added, 'removed', v_removed);
end;
$$;
revoke execute on function public.apply_qbo_costs(date, jsonb) from public, anon;
grant execute on function public.apply_qbo_costs(date, jsonb) to authenticated;

create or replace function public.qbo_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_staff() then null
    else coalesce((select jsonb_build_object('connected', true, 'connected_at', connected_at,
                     'expense_account', expense_account, 'income_item', income_item,
                     'refresh_expires_at', refresh_expires_at, 'auto_send_bills', auto_send_bills,
                     'costs_from', costs_from, 'costs_pulled_at', costs_pulled_at) from public.qbo_connection),
                  jsonb_build_object('connected', false)) end
$$;

-- A budget copied or priced from a job with QuickBooks costs carries those numbers
-- along. The line is marked, so the AI tools leave its budget out too.
alter table public.budget_lines add column from_quickbooks boolean not null default false;

create or replace function public.mark_budget_from_quickbooks() returns trigger
language plpgsql set search_path = public as $$
begin
  if not new.from_quickbooks then
    new.from_quickbooks := exists (
      select 1
        from public.projects p
        join (
          select c.project_id, c.category as label from public.cost_entries c where c.source = 'quickbooks'
          union all
          select c.project_id, coalesce(nullif(b.category, ''), b.name)
            from public.cost_entries c join public.budget_lines b on b.id = c.budget_line_id where c.source = 'quickbooks'
          union all
          select b.project_id, coalesce(nullif(b.category, ''), b.name) from public.budget_lines b where b.from_quickbooks
        ) q on q.project_id = p.started_from_project_id
       where p.id = new.project_id
         and lower(trim(q.label)) = lower(trim(coalesce(nullif(new.category, ''), new.name))));
  end if;
  return new;
end;
$$;
create trigger mark_budget_from_quickbooks before insert on public.budget_lines
  for each row execute function public.mark_budget_from_quickbooks();
