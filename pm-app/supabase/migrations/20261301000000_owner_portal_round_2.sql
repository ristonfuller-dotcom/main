-- Owner portal, round 2. "Owner" is the building owner (a client).
--   1. Schedule: staff keep one schedule. The owner sees a copy of it that only
--      changes when staff press "Update the owner": the work staff picked, the
--      name staff gave it, and the dates as of that moment. A date that moves
--      later stays private until staff send it. Notes, subs, slack, what a task
--      waits on, % done and the history never leave the staff side.
--   2. Job updates: a short note with photos.
--   3. Questions, next to "Ask for a change".
--   4. A change order the owner was never sent stays hidden after it's cancelled.

-- ---------------------------------------------------------------------------
-- 1. The owner's copy of the schedule
-- ---------------------------------------------------------------------------
create table public.owner_schedule (
  task_id uuid primary key references public.schedule_tasks(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  shown boolean not null default true,
  owner_name text,             -- what the owner sees it called; null = the task's own name
  -- What the owner sees right now (null shared_at = nothing).
  shared_name text,
  shared_start date,
  shared_end date,
  shared_at timestamptz,
  check (shared_at is null or (shown and shared_name is not null))
);
create index owner_schedule_project_idx on public.owner_schedule (project_id);
alter table public.owner_schedule enable row level security;
create policy owner_schedule_staff on public.owner_schedule for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- Owners could read whole task rows before (notes, sub, waiting on). Not anymore.
drop policy schedule_client on public.schedule_tasks;

-- Save the picks and names, and send the owner today's dates for the picked
-- tasks. p_items: [{"id": task, "shown": true, "name": "Foundation"}].
-- Tasks not in the list (added since the page was opened) are left as they are.
create function public.share_owner_schedule(p_project uuid, p_items jsonb) returns void
language plpgsql set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Only the team can update the owner''s schedule.';
  end if;
  insert into public.owner_schedule (task_id, project_id, shown, owner_name, shared_name, shared_start, shared_end, shared_at)
  select t.id, t.project_id, i.shown, i.name,
         case when i.shown then coalesce(i.name, t.name) end,
         case when i.shown then t.start_date end,
         case when i.shown then t.end_date end,
         case when i.shown then now() end
    from (select (x->>'id')::uuid as id, coalesce((x->>'shown')::boolean, false) as shown, nullif(trim(x->>'name'), '') as name
            from jsonb_array_elements(p_items) x) i
    join public.schedule_tasks t on t.id = i.id and t.project_id = p_project
  on conflict (task_id) do update
    set shown = excluded.shown, owner_name = excluded.owner_name, shared_name = excluded.shared_name,
        shared_start = excluded.shared_start, shared_end = excluded.shared_end, shared_at = excluded.shared_at;
end;
$$;
revoke execute on function public.share_owner_schedule(uuid, jsonb) from public, anon;
grant execute on function public.share_owner_schedule(uuid, jsonb) to authenticated;

-- What the owner sees. "state" is live (done and under way update by themselves);
-- names and dates are the shared copy. Staff can ask for one job, for the preview.
create function public.owner_schedule_view(p_project uuid default null)
returns table (id uuid, project_id uuid, name text, start_date date, end_date date, state text, shared_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.task_id, s.project_id, s.shared_name, s.shared_start, s.shared_end,
         case when t.status = 'done' then 'done' when t.status = 'in_progress' then 'now' else 'next' end,
         s.shared_at
    from public.owner_schedule s
    join public.schedule_tasks t on t.id = s.task_id
    join public.projects p on p.id = s.project_id
   where s.shared_at is not null
     and (p_project is null or s.project_id = p_project)
     and ((p.client_id is not null and p.client_id = public.my_client_id())
          or (p_project is not null and public.is_staff()))
   order by s.shared_start nulls last, s.shared_end, t.sort, s.shared_name
$$;
revoke execute on function public.owner_schedule_view(uuid) from public, anon;
grant execute on function public.owner_schedule_view(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Job updates
-- ---------------------------------------------------------------------------
create table public.owner_updates (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  body text not null check (length(trim(body)) > 0),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index owner_updates_project_idx on public.owner_updates (project_id, created_at desc);
alter table public.owner_updates enable row level security;
create policy owner_updates_staff on public.owner_updates for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy owner_updates_client on public.owner_updates for select to authenticated
  using (exists (select 1 from public.projects p where p.id = owner_updates.project_id
                   and p.client_id is not null and p.client_id = public.my_client_id()));
alter table public.documents add column owner_update_id uuid references public.owner_updates(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 3. Questions
-- ---------------------------------------------------------------------------
alter table public.owner_requests
  add column kind text not null default 'change' check (kind in ('change', 'question')),
  add column answered_at timestamptz;

-- ---------------------------------------------------------------------------
-- 4. Change orders: hide the ones the owner was never sent. Approved ones always
--    show, because they change the contract price. Changes that only move a sub's
--    contract (price to the owner is 0) never show unless they were sent.
-- ---------------------------------------------------------------------------
create or replace function public.client_change_orders()
returns table (id uuid, project_id uuid, number int, title text, description text, price_change numeric,
               days_change int, status public.co_status, sent_at timestamptz, approved_at timestamptz,
               approved_by_name text)
language sql stable security definer set search_path = public as $$
  select c.id, c.project_id, c.number, c.title, c.description, c.price_change, c.days_change, c.status,
         c.sent_at, c.approved_at, c.approved_by_name
  from public.change_orders c join public.projects p on p.id = c.project_id
  where p.client_id is not null and p.client_id = public.my_client_id()
    and c.status <> 'draft' and (c.status in ('sent', 'approved') or c.sent_at is not null)
    and not (c.price_change = 0 and c.sub_change <> 0 and c.sent_at is null)
  order by c.number
$$;
