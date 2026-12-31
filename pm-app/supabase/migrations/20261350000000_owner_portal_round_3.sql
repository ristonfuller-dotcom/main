-- Owner portal, round 3: for someone buying a building.
-- 1. A change order can name the work it changes. It has to be signed before that work starts.
-- 2. The walk-through list: what's left, worked through together before closing.
-- 3. After closing: a buyer sees their own warranty and reports a problem.

-- ---------------------------------------------------------------------------
-- 1. Change orders are signed before the work they change starts
-- ---------------------------------------------------------------------------
alter table public.change_orders add column before_task_id uuid references public.schedule_tasks(id) on delete set null;
create index change_orders_before_task_idx on public.change_orders (before_task_id) where before_task_id is not null;

create function public.change_order_before_work() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_task public.schedule_tasks;
begin
  if new.before_task_id is null then
    return new;
  end if;
  select * into v_task from public.schedule_tasks where id = new.before_task_id;
  if v_task.project_id is distinct from new.project_id then
    raise exception 'That work isn''t on this job''s schedule.';
  end if;
  if v_task.status = 'not_started' or (tg_op = 'UPDATE' and new.status = old.status) then
    return new;
  end if;
  if new.status = 'sent' then
    raise exception 'This work has already started, so it''s too late to send a change order for it.';
  end if;
  -- Staff can still record one that was signed on paper before the work started.
  if tg_op = 'UPDATE' and old.status = 'sent' and new.status = 'approved' and not public.is_staff() then
    raise exception 'This work has already started, so it can''t be changed now. Ask your builder what''s still possible.';
  end if;
  return new;
end;
$$;
create trigger change_orders_before_work before insert or update of status, before_task_id, project_id on public.change_orders
  for each row execute function public.change_order_before_work();

-- Same list as before, plus when the work starts (the date the owner was sent, if they
-- were sent one) and whether it already has. The task itself is never named here.
drop function public.client_change_orders();
create function public.client_change_orders()
returns table (id uuid, project_id uuid, number int, title text, description text, price_change numeric,
               days_change int, status public.co_status, sent_at timestamptz, approved_at timestamptz,
               approved_by_name text, work_starts date, work_started boolean)
language sql stable security definer set search_path = public as $$
  select c.id, c.project_id, c.number, c.title, c.description, c.price_change, c.days_change, c.status,
         c.sent_at, c.approved_at, c.approved_by_name,
         case when s.shown and s.shared_at is not null then s.shared_start else t.start_date end,
         coalesce(t.status <> 'not_started', false)
  from public.change_orders c join public.projects p on p.id = c.project_id
  left join public.schedule_tasks t on t.id = c.before_task_id
  left join public.owner_schedule s on s.task_id = t.id
  where p.client_id is not null and p.client_id = public.my_client_id()
    and c.status <> 'draft' and (c.status in ('sent', 'approved') or c.sent_at is not null)
    and not (c.price_change = 0 and c.sub_change <> 0 and c.sent_at is null)
  order by c.number
$$;
revoke execute on function public.client_change_orders() from public, anon;
grant execute on function public.client_change_orders() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The walk-through list. Its items are punch list items, so a sub assigned to
--    one sees it in their portal like any other.
-- ---------------------------------------------------------------------------
alter table public.todos
  add column owner_shown boolean not null default false,  -- on the walk-through list
  add column owner_added boolean not null default false,  -- the owner put it there
  add column owner_note text;                             -- why the owner says it isn't right yet

create table public.owner_walkthroughs (
  project_id uuid primary key references public.projects(id) on delete cascade,
  walk_on date,
  opened_at timestamptz not null default now(),
  ready_at timestamptz,      -- staff say it's all fixed and ready to check
  signed_at timestamptz,
  signed_name text,
  signed_how text check (signed_how in ('portal', 'in_person')),
  signed_ip text,
  signed_user_agent text,
  signed_items jsonb         -- the list as it was when they signed
);
alter table public.owner_walkthroughs enable row level security;
create policy owner_walkthroughs_staff on public.owner_walkthroughs for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy owner_walkthroughs_client on public.owner_walkthroughs for select to authenticated
  using (exists (select 1 from public.projects p where p.id = owner_walkthroughs.project_id
                   and p.client_id is not null and p.client_id = public.my_client_id()));

-- Signing goes through sign_owner_walkthrough() only, and a signed list stays as signed.
create function public.owner_walkthrough_guard() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op <> 'INSERT' and old.signed_at is not null then
      raise exception 'This walk-through list is signed off, so it can''t be changed.';
    end if;
    if tg_op <> 'DELETE' and (new.signed_at is not null or new.signed_items is not null or new.signed_name is not null) then
      raise exception 'The owner signs the walk-through list.';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;
create trigger owner_walkthroughs_guard before insert or update or delete on public.owner_walkthroughs
  for each row execute function public.owner_walkthrough_guard();

-- The owner's own job, with its list open and not signed yet. Locks the list. Internal.
create function public.my_open_walkthrough(p_project uuid) returns public.owner_walkthroughs
language plpgsql security definer set search_path = public as $$
declare
  v public.owner_walkthroughs;
begin
  select w.* into v from public.owner_walkthroughs w join public.projects p on p.id = w.project_id
   where w.project_id = p_project
     and (public.is_staff() or (p.client_id is not null and p.client_id = public.my_client_id()))
   for update of w;
  if not found then
    raise exception 'Walk-through list not found';
  end if;
  if v.signed_at is not null then
    raise exception 'This walk-through list is already signed off.';
  end if;
  return v;
end;
$$;
revoke execute on function public.my_open_walkthrough(uuid) from public, anon, authenticated;

-- What the owner sees of each item. Never the sub, notes or due date.
create function public.owner_walkthrough_view(p_project uuid default null)
returns table (id uuid, project_id uuid, title text, location text, done boolean, owner_added boolean, owner_note text)
language sql stable security definer set search_path = public as $$
  select t.id, t.project_id, t.title, t.location, t.done_at is not null, t.owner_added, t.owner_note
  from public.todos t join public.owner_walkthroughs w on w.project_id = t.project_id
  join public.projects p on p.id = t.project_id
  where t.owner_shown and w.signed_at is null
    and ((p.client_id is not null and p.client_id = public.my_client_id() and (p_project is null or p.id = p_project))
         or (public.is_staff() and p.id = p_project))
  order by t.created_at, t.title
$$;

create function public.owner_add_walkthrough(p_project uuid, p_titles text[], p_location text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_titles text[];
begin
  perform public.my_open_walkthrough(p_project);
  select array_agg(left(trim(x), 300)) into v_titles from unnest(p_titles) x where trim(x) <> '';
  if v_titles is null then
    raise exception 'Type what you noticed first.';
  end if;
  if cardinality(v_titles) > 50 or (select count(*) from public.todos where project_id = p_project and owner_shown) + cardinality(v_titles) > 500 then
    raise exception 'That''s a lot at once. Add up to 50 at a time.';
  end if;
  insert into public.todos (project_id, kind, title, location, owner_shown, owner_added)
  select p_project, 'punch', x, nullif(left(trim(coalesce(p_location, '')), 200), ''), true, true from unnest(v_titles) x;
  update public.owner_walkthroughs set ready_at = null where project_id = p_project;
end;
$$;

-- "Not right yet": the item opens again, for whoever is fixing it.
create function public.owner_reopen_walkthrough_item(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_project uuid;
begin
  select project_id into v_project from public.todos where id = p_id and owner_shown;
  if v_project is null then
    raise exception 'Walk-through list not found';
  end if;
  perform public.my_open_walkthrough(v_project);
  update public.todos set done_at = null, done_by_name = null, owner_note = nullif(left(trim(coalesce(p_note, '')), 1000), '')
   where id = p_id;
  update public.owner_walkthroughs set ready_at = null where project_id = v_project;
end;
$$;

-- The owner signs in their portal, or staff type the owner's name on the walk itself.
create function public.sign_owner_walkthrough(p_project uuid, p_name text, p_ip text, p_user_agent text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v public.owner_walkthroughs := public.my_open_walkthrough(p_project);
begin
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Type your full name to sign.';
  end if;
  if v.ready_at is null and not public.is_staff() then
    raise exception 'Your builder is still working on the list.';
  end if;
  if exists (select 1 from public.todos where project_id = p_project and owner_shown and done_at is null) then
    raise exception 'Something on the list isn''t finished yet.';
  end if;
  update public.owner_walkthroughs
     set signed_at = now(), signed_name = left(trim(p_name), 200),
         signed_how = case when public.is_staff() then 'in_person' else 'portal' end,
         signed_ip = left(p_ip, 100), signed_user_agent = left(p_user_agent, 400),
         signed_items = coalesce((select jsonb_agg(jsonb_build_object('title', title, 'location', location) order by created_at, title)
                                    from public.todos where project_id = p_project and owner_shown), '[]'::jsonb)
   where project_id = p_project;
end;
$$;
revoke execute on function public.owner_walkthrough_view(uuid), public.owner_add_walkthrough(uuid, text[], text),
  public.owner_reopen_walkthrough_item(uuid, text), public.sign_owner_walkthrough(uuid, text, text, text) from public, anon;
grant execute on function public.owner_walkthrough_view(uuid), public.owner_add_walkthrough(uuid, text[], text),
  public.owner_reopen_walkthrough_item(uuid, text), public.sign_owner_walkthrough(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. A sale can name the buyer's client record. That login then sees that one sale's
--    warranty and what they reported on it, and nothing else about the job.
-- ---------------------------------------------------------------------------
alter table public.warranty_sales add column client_id uuid references public.clients(id) on delete set null;
create index warranty_sales_client_idx on public.warranty_sales (client_id) where client_id is not null;

create function public.owner_warranties()
returns table (id uuid, job text, address text, unit text, closed_on date, ends_on date)
language sql stable security definer set search_path = public as $$
  select s.id, p.name, p.address, s.unit, s.closed_on, coalesce(s.ends_on, (s.closed_on + interval '1 year')::date)
  from public.warranty_sales s join public.projects p on p.id = s.project_id
  where s.client_id is not null and s.client_id = public.my_client_id()
  order by s.closed_on desc, s.unit
$$;

create function public.owner_warranty_reports()
returns table (id uuid, sale_id uuid, title text, location text, reported_on date, done boolean)
language sql stable security definer set search_path = public as $$
  select t.id, s.id, t.title, t.location, t.reported_on, t.done_at is not null
  from public.todos t join public.warranty_sales s on s.id = t.warranty_sale_id
  where t.kind = 'warranty' and t.owner_added
    and s.client_id is not null and s.client_id = public.my_client_id()
  order by t.created_at desc
$$;

-- Returns the job, for the email to staff.
create function public.owner_report_problem(p_sale uuid, p_title text, p_location text, p_details text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v public.warranty_sales;
  v_today date := (now() at time zone 'America/Anchorage')::date;
begin
  select * into v from public.warranty_sales
   where id = p_sale and client_id is not null and client_id = public.my_client_id();
  if not found then
    raise exception 'Warranty not found';
  end if;
  if v_today > coalesce(v.ends_on, (v.closed_on + interval '1 year')::date) then
    raise exception 'This warranty has ended.';
  end if;
  if coalesce(trim(p_title), '') = '' then
    raise exception 'Say in a few words what''s wrong.';
  end if;
  insert into public.todos (project_id, kind, title, location, notes, reported_on, warranty_sale_id, owner_added)
  values (v.project_id, 'warranty', left(trim(p_title), 300), nullif(left(trim(coalesce(p_location, '')), 200), ''),
          nullif(left(trim(coalesce(p_details, '')), 4000), ''), v_today, v.id, true);
  return v.project_id;
end;
$$;
revoke execute on function public.owner_warranties(), public.owner_warranty_reports(),
  public.owner_report_problem(uuid, text, text, text) from public, anon;
grant execute on function public.owner_warranties(), public.owner_warranty_reports(),
  public.owner_report_problem(uuid, text, text, text) to authenticated;
