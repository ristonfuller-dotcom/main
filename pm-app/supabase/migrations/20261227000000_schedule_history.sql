-- Schedule history, for planning future jobs.
--
-- 1. Original dates: each task keeps the dates it was first given
--    (baseline_start / baseline_end), so the schedule can show how far it
--    slipped. Tasks already on the schedule start with today's dates.
-- 2. Change log: every time a task's dates change, a row records the old and
--    new dates, who did it, when, and why (optional). Tasks that move because
--    a task they wait on moved say so.
-- 3. Actual start and finish: set when % done first goes above 0 and when it
--    hits 100. Both can be corrected by hand.

alter table public.schedule_tasks
  add column baseline_start date,
  add column baseline_end date,
  add column actual_start date,
  add column actual_finish date,
  add column change_reason text; -- set with a date change; copied to the log, never kept

update public.schedule_tasks set baseline_start = start_date, baseline_end = end_date where start_date is not null;
update public.schedule_tasks set actual_start = least(start_date, (now() at time zone 'America/Anchorage')::date)
  where percent_complete > 0 and start_date is not null;
update public.schedule_tasks set actual_start = coalesce(actual_start, (now() at time zone 'America/Anchorage')::date) where percent_complete > 0;
update public.schedule_tasks set actual_finish = greatest(actual_start, least(end_date, (now() at time zone 'America/Anchorage')::date))
  where percent_complete >= 100 and end_date is not null;

create table public.schedule_task_changes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  task_id uuid references public.schedule_tasks(id) on delete set null,
  task_name text not null,
  changed_at timestamptz not null default now(),
  changed_by uuid default auth.uid(),
  changed_by_name text,
  old_start date,
  old_end date,
  new_start date,
  new_end date,
  reason text
);
create index schedule_task_changes_project_idx on public.schedule_task_changes (project_id, changed_at desc);
create index schedule_task_changes_task_idx on public.schedule_task_changes (task_id);
alter table public.schedule_task_changes enable row level security;
create policy schedule_changes_staff on public.schedule_task_changes for select to authenticated
  using (public.is_staff());

-- Runs after the dependency and % done triggers (they fire in name order).
create function public.track_task_history() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'America/Anchorage')::date;
begin
  if new.start_date is not null and new.baseline_start is null then
    new.baseline_start := new.start_date;
    new.baseline_end := new.end_date;
  end if;
  if tg_op = 'UPDATE' and (new.start_date is distinct from old.start_date or new.end_date is distinct from old.end_date) then
    insert into public.schedule_task_changes
      (project_id, task_id, task_name, changed_by_name, old_start, old_end, new_start, new_end, reason)
    values
      (new.project_id, new.id, new.name,
       (select coalesce(nullif(full_name, ''), email) from public.profiles where id = auth.uid()),
       old.start_date, old.end_date, new.start_date, new.end_date, nullif(trim(new.change_reason), ''));
  end if;
  new.change_reason := null;

  -- Actual start and finish follow % done unless they were just set by hand.
  if tg_op = 'INSERT' or new.percent_complete is distinct from old.percent_complete then
    if new.percent_complete > 0 and new.actual_start is null then
      new.actual_start := case when new.start_date is not null and new.start_date < v_today then new.start_date else v_today end;
    end if;
    if new.percent_complete >= 100 and new.actual_finish is null then
      -- Marked done after its end date: assume it finished on the (kept up to date) end date.
      new.actual_finish := case when new.end_date is not null and new.end_date < v_today then greatest(new.end_date, new.actual_start) else v_today end;
    end if;
    if new.percent_complete < 100 and tg_op = 'UPDATE' and new.actual_finish is not distinct from old.actual_finish then
      new.actual_finish := null;
    end if;
    if new.percent_complete <= 0 and tg_op = 'UPDATE' and new.actual_start is not distinct from old.actual_start then
      new.actual_start := null;
    end if;
  end if;
  if new.actual_start is not null and new.actual_finish is not null and new.actual_finish < new.actual_start then
    raise exception 'The actual finish is before the actual start.';
  end if;
  return new;
end;
$$;
create trigger schedule_tasks_zhistory before insert or update on public.schedule_tasks
  for each row execute function public.track_task_history();

-- Tasks moved by a task they wait on say why in the log.
create or replace function public.push_dependent_tasks() returns trigger
language plpgsql as $$
begin
  if new.end_date is null then
    return null;
  end if;
  if old.end_date is null or new.end_date > old.end_date then
    update public.schedule_tasks
       set start_date = start_date,
           change_reason = 'Moved because ' || new.name || ' moved'
     where after_task_id = new.id and start_date is not null and start_date <= new.end_date;
  end if;
  if old.end_date is null then
    update public.schedule_tasks
       set start_date = new.end_date + 1,
           end_date = new.end_date + coalesce(planned_days, 1),
           change_reason = 'Scheduled when ' || new.name || ' got dates'
     where after_task_id = new.id and start_date is null;
  end if;
  return null;
end;
$$;
