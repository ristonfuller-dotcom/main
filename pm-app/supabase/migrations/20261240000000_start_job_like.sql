-- "Start a new job like this one" (2026-12-19). Makes a new job from a past
-- job in one step, so a half-copied job can't be left behind:
--   * the job itself (name, square feet, units, type, lender), "Planning"
--   * every bid package as a draft: title, trade, what's included, its scope
--     checklist, and (optionally) the same subs invited. No bids, prices,
--     files or awards are copied, and nothing is sent.
--   * the schedule, worked out by src/lib/start-like.ts (planSchedule): each
--     task with its sub, what it waits on and the days it really took
--   * a starting budget, worked out by src/lib/start-like.ts (scaleBudget)
-- Staff only. Row-level security still applies (security invoker).

alter table public.projects add column if not exists started_from_project_id uuid
  references public.projects(id) on delete set null;

create or replace function public.start_job_like(
  p_source uuid,
  p_name text,
  p_square_feet numeric,
  p_units int,
  p_packages boolean,
  p_invite_same_subs boolean,
  p_bid_due date,
  p_tasks jsonb,   -- [{key, after_key, name, sub_id, start_date, end_date, planned_days, sort}] in order
  p_budget jsonb   -- [{category, amount}]
) returns uuid
language plpgsql security invoker set search_path = public as $$
declare
  v_src public.projects;
  v_id uuid;
  v_scope record;
  v_new_scope uuid;
  v_task jsonb;
  v_map jsonb := '{}'::jsonb;
  v_task_id uuid;
  v_i int := 0;
begin
  if not public.is_staff() then
    raise exception 'Only staff can start jobs.';
  end if;
  select * into v_src from public.projects where id = p_source;
  if not found then
    raise exception 'The job to copy from was not found.';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Give the new job a name.';
  end if;

  insert into public.projects (name, status, square_feet, units, project_type, lender, contract_type, started_from_project_id, notes)
  values (
    trim(p_name), 'lead',
    case when p_square_feet > 0 then p_square_feet end,
    case when p_units > 0 then p_units end,
    v_src.project_type, v_src.lender, v_src.contract_type, p_source,
    'Started from ' || v_src.name || ' on ' || to_char((now() at time zone 'America/Anchorage')::date, 'Mon DD, YYYY') || '.'
  )
  returning id into v_id;

  if p_packages then
    for v_scope in
      select id, title, trade, description from public.scopes where project_id = p_source order by created_at
    loop
      insert into public.scopes (project_id, title, trade, description, bid_due, status)
      values (v_id, v_scope.title, v_scope.trade, v_scope.description, p_bid_due, 'draft')
      returning id into v_new_scope;
      insert into public.scope_items (scope_id, label, is_alternate, sort)
        select v_new_scope, label, is_alternate, sort from public.scope_items where scope_id = v_scope.id;
      if p_invite_same_subs then
        insert into public.scope_invites (scope_id, sub_id)
          select v_new_scope, sub_id from public.scope_invites where scope_id = v_scope.id;
      end if;
    end loop;
  end if;

  for v_task in select * from jsonb_array_elements(coalesce(p_tasks, '[]'::jsonb))
  loop
    insert into public.schedule_tasks (project_id, name, sub_id, start_date, end_date, planned_days, sort, after_task_id)
    values (
      v_id,
      v_task->>'name',
      nullif(v_task->>'sub_id', '')::uuid,
      nullif(v_task->>'start_date', '')::date,
      nullif(v_task->>'end_date', '')::date,
      least(greatest(coalesce((v_task->>'planned_days')::int, 1), 1), 3650),
      coalesce((v_task->>'sort')::int, v_i),
      case when v_task->>'after_key' is not null then (v_map->>(v_task->>'after_key'))::uuid end
    )
    returning id into v_task_id;
    v_map := v_map || jsonb_build_object(v_task->>'key', v_task_id::text);
    v_i := v_i + 1;
  end loop;

  insert into public.budget_lines (project_id, name, category, budgeted_cost, price, source, sort)
    select v_id, b->>'category', b->>'category', (b->>'amount')::numeric, (b->>'amount')::numeric, 'manual', (ord - 1)::int
      from jsonb_array_elements(coalesce(p_budget, '[]'::jsonb)) with ordinality as x(b, ord)
     where coalesce(trim(b->>'category'), '') <> '' and (b->>'amount')::numeric > 0;

  return v_id;
end;
$$;

grant execute on function public.start_job_like(uuid, text, numeric, int, boolean, boolean, date, jsonb, jsonb) to authenticated;
