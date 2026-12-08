-- Tasks with no dates yet ("Not scheduled yet"). Example: MEA electrical
-- install, waiting on the utility's supervisor approval. The task sits on the
-- job's schedule with what it is waiting on and a planned length in days, but
-- stays off the chart and calendar until it gets a start date.
--
-- A task has both dates or neither. When a task gets its dates, any task that
-- waits on it and has no dates yet is put on the schedule the day after it
-- ends, for its planned number of days (1 if none was given), and so on down
-- the chain.

alter table public.schedule_tasks alter column start_date drop not null;
alter table public.schedule_tasks alter column end_date drop not null;
alter table public.schedule_tasks drop constraint if exists schedule_tasks_check;
alter table public.schedule_tasks add constraint schedule_tasks_dates_check check (
  (start_date is null and end_date is null)
  or (start_date is not null and end_date is not null and end_date >= start_date)
);
alter table public.schedule_tasks add column waiting_on text;
alter table public.schedule_tasks add column planned_days int check (planned_days is null or planned_days between 1 and 3650);

create or replace function public.check_task_dependency() returns trigger
language plpgsql as $$
declare
  v_pred public.schedule_tasks;
  v_cur uuid;
  v_hops int := 0;
  v_gap int;
begin
  if new.after_task_id is null then
    return new;
  end if;
  if new.after_task_id = new.id then
    raise exception 'A task can''t wait on itself.';
  end if;
  select * into v_pred from public.schedule_tasks where id = new.after_task_id;
  if not found or v_pred.project_id <> new.project_id then
    raise exception 'A task can only wait on a task in the same job.';
  end if;
  -- No loops (A waits on B waits on A).
  v_cur := v_pred.after_task_id;
  while v_cur is not null and v_hops < 500 loop
    if v_cur = new.id then
      raise exception 'That would make the tasks wait on each other in a loop.';
    end if;
    select after_task_id into v_cur from public.schedule_tasks where id = v_cur;
    v_hops := v_hops + 1;
  end loop;
  -- Can't start before the task it waits on is finished. Nothing to check
  -- while either task has no dates yet.
  if new.start_date is not null and v_pred.end_date is not null and new.start_date <= v_pred.end_date then
    v_gap := (v_pred.end_date + 1) - new.start_date;
    new.start_date := new.start_date + v_gap;
    new.end_date := new.end_date + v_gap;
  end if;
  return new;
end;
$$;

create or replace function public.push_dependent_tasks() returns trigger
language plpgsql as $$
begin
  if new.end_date is null then
    return null;
  end if;
  if old.end_date is null or new.end_date > old.end_date then
    -- Dated tasks waiting on this one: the before-trigger moves each to the
    -- day after; that update fires this trigger again down the chain.
    update public.schedule_tasks set start_date = start_date
      where after_task_id = new.id and start_date is not null and start_date <= new.end_date;
  end if;
  if old.end_date is null then
    -- This task just got its dates: schedule the undated tasks waiting on it.
    update public.schedule_tasks
       set start_date = new.end_date + 1,
           end_date = new.end_date + coalesce(planned_days, 1)
     where after_task_id = new.id and start_date is null;
  end if;
  return null;
end;
$$;
