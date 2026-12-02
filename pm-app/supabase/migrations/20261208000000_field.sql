-- Field work: schedule, daily logs (with photos), to-dos and punch list,
-- and client selections.

-- ---------------------------------------------------------------------------
-- Schedule
-- ---------------------------------------------------------------------------

create type public.task_status as enum ('not_started', 'in_progress', 'done');

create table public.schedule_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  start_date date not null,
  end_date date not null,
  sub_id uuid references public.subs(id) on delete set null,
  status public.task_status not null default 'not_started',
  notes text,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index schedule_tasks_project_idx on public.schedule_tasks (project_id, start_date);
create index schedule_tasks_sub_idx on public.schedule_tasks (sub_id);

-- ---------------------------------------------------------------------------
-- Daily logs
-- ---------------------------------------------------------------------------

create table public.daily_logs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  log_date date not null default current_date,
  weather text,
  temp_f int,
  crew_count int,
  work_done text,
  issues text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, log_date)
);
create trigger daily_logs_touch before update on public.daily_logs
  for each row execute function public.touch_updated_at();

alter table public.documents add column daily_log_id uuid references public.daily_logs(id) on delete cascade;
create index documents_daily_log_idx on public.documents (daily_log_id);

-- ---------------------------------------------------------------------------
-- To-dos and punch list
-- ---------------------------------------------------------------------------

create table public.todos (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null default 'todo' check (kind in ('todo', 'punch')),
  title text not null,
  location text,
  notes text,
  assigned_sub_id uuid references public.subs(id) on delete set null,
  due_date date,
  done_at timestamptz,
  done_by_name text,
  created_at timestamptz not null default now()
);
create index todos_project_idx on public.todos (project_id);
create index todos_sub_idx on public.todos (assigned_sub_id);

-- A sub marks their own item done (or not done).
create function public.sub_set_todo_done(p_id uuid, p_done boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_sub uuid := public.my_sub_id();
  v_name text;
begin
  if v_sub is null or not exists (select 1 from public.todos where id = p_id and assigned_sub_id = v_sub) then
    raise exception 'Item not found';
  end if;
  select name into v_name from public.subs where id = v_sub;
  update public.todos
    set done_at = case when p_done then now() else null end,
        done_by_name = case when p_done then v_name else null end
    where id = p_id;
end;
$$;

-- Jobs a sub is involved in now also include schedule and punch items.
create or replace function public.sub_projects()
returns table (id uuid, name text, address text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.address from public.projects p
  where public.my_sub_id() is not null
    and (exists (select 1 from public.scopes s join public.scope_invites i on i.scope_id = s.id
                 where s.project_id = p.id and i.sub_id = public.my_sub_id() and s.status <> 'draft')
         or exists (select 1 from public.subcontracts c where c.project_id = p.id and c.sub_id = public.my_sub_id())
         or exists (select 1 from public.schedule_tasks t where t.project_id = p.id and t.sub_id = public.my_sub_id())
         or exists (select 1 from public.todos d where d.project_id = p.id and d.assigned_sub_id = public.my_sub_id()))
$$;

-- ---------------------------------------------------------------------------
-- Selections: finishes the client picks, against an allowance.
-- ---------------------------------------------------------------------------

create type public.selection_status as enum ('open', 'chosen', 'approved');

create table public.selections (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  category text not null,
  item text not null,
  allowance numeric(12,2) not null default 0,
  due_date date,
  status public.selection_status not null default 'open',
  chosen_option_id uuid,
  client_notes text,
  chosen_at timestamptz,
  change_order_id uuid references public.change_orders(id) on delete set null,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index selections_project_idx on public.selections (project_id);

create table public.selection_options (
  id uuid primary key default gen_random_uuid(),
  selection_id uuid not null references public.selections(id) on delete cascade,
  name text not null,
  price numeric(12,2) not null default 0,
  notes text,
  link text check (link is null or link ~* '^https?://'),
  sort int not null default 0
);
alter table public.selections add constraint selections_chosen_fk
  foreign key (chosen_option_id) references public.selection_options(id) on delete set null;

-- The client picks an option (until staff approve it).
create function public.choose_selection(p_selection_id uuid, p_option_id uuid, p_notes text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_sel public.selections;
  v_client uuid;
begin
  select * into v_sel from public.selections where id = p_selection_id for update;
  select client_id into v_client from public.projects where id = v_sel.project_id;
  if v_sel.id is null or not (public.is_staff() or (v_client is not null and v_client = public.my_client_id())) then
    raise exception 'Selection not found';
  end if;
  if v_sel.status = 'approved' then
    raise exception 'This selection is already approved. Ask us to change it.';
  end if;
  if not exists (select 1 from public.selection_options where id = p_option_id and selection_id = p_selection_id) then
    raise exception 'Pick one of the options.';
  end if;
  update public.selections
    set chosen_option_id = p_option_id, status = 'chosen', chosen_at = now(),
        client_notes = nullif(trim(p_notes), '')
    where id = p_selection_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.schedule_tasks enable row level security;
alter table public.daily_logs enable row level security;
alter table public.todos enable row level security;
alter table public.selections enable row level security;
alter table public.selection_options enable row level security;

create policy schedule_staff on public.schedule_tasks for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy schedule_sub on public.schedule_tasks for select to authenticated
  using (sub_id is not null and sub_id = public.my_sub_id());
create policy schedule_client on public.schedule_tasks for select to authenticated
  using (exists (select 1 from public.projects p where p.id = schedule_tasks.project_id
                 and p.client_id is not null and p.client_id = public.my_client_id()));

create policy daily_logs_staff on public.daily_logs for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

create policy todos_staff on public.todos for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy todos_sub on public.todos for select to authenticated
  using (assigned_sub_id is not null and assigned_sub_id = public.my_sub_id());

create policy selections_staff on public.selections for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy selections_client on public.selections for select to authenticated
  using (exists (select 1 from public.projects p where p.id = selections.project_id
                 and p.client_id is not null and p.client_id = public.my_client_id()));
create policy selection_options_staff on public.selection_options for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy selection_options_client on public.selection_options for select to authenticated
  using (exists (select 1 from public.selections s where s.id = selection_options.selection_id));

revoke execute on function public.sub_set_todo_done(uuid, boolean) from public, anon;
revoke execute on function public.choose_selection(uuid, uuid, text) from public, anon;
grant execute on function public.sub_set_todo_done(uuid, boolean) to authenticated;
grant execute on function public.choose_selection(uuid, uuid, text) to authenticated;
