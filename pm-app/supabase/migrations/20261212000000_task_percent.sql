-- Percent complete on schedule tasks. The percent and the status stay in step:
-- 0% = not started, 1-99% = in progress, 100% = done.
alter table public.schedule_tasks add column percent_complete int not null default 0
  check (percent_complete between 0 and 100);
update public.schedule_tasks set percent_complete = 100 where status = 'done';

create function public.sync_task_percent() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.percent_complete is distinct from old.percent_complete then
    new.status := case when new.percent_complete >= 100 then 'done'
                       when new.percent_complete <= 0 then 'not_started'
                       else 'in_progress' end::public.task_status;
  elsif tg_op = 'INSERT' or new.status is distinct from old.status then
    if new.status = 'done' then
      new.percent_complete := 100;
    elsif new.status = 'not_started' then
      new.percent_complete := 0;
    elsif new.percent_complete >= 100 then
      new.percent_complete := 50;
    end if;
  end if;
  return new;
end;
$$;
create trigger schedule_tasks_percent before insert or update on public.schedule_tasks
  for each row execute function public.sync_task_percent();

-- ---------------------------------------------------------------------------
-- Dependencies: a task can wait for one other task to finish ("starts after").
-- When a task's end date moves later, every task waiting on it slides later by
-- just enough to start the next day, and so on down the chain. Tasks that
-- don't depend on it stay put. Moving a task earlier never pulls others in.
-- ---------------------------------------------------------------------------
alter table public.schedule_tasks add column after_task_id uuid references public.schedule_tasks(id) on delete set null;
create index schedule_tasks_after_idx on public.schedule_tasks (after_task_id);

create function public.check_task_dependency() returns trigger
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
  -- Can't start before the task it waits on is finished.
  if new.start_date <= v_pred.end_date then
    v_gap := (v_pred.end_date + 1) - new.start_date;
    new.start_date := new.start_date + v_gap;
    new.end_date := new.end_date + v_gap;
  end if;
  return new;
end;
$$;
create trigger schedule_tasks_dependency before insert or update of start_date, end_date, after_task_id on public.schedule_tasks
  for each row execute function public.check_task_dependency();

create function public.push_dependent_tasks() returns trigger
language plpgsql as $$
begin
  if new.end_date > old.end_date then
    -- The before-trigger on each waiting task moves it to the day after; that
    -- update fires this trigger again for the tasks waiting on it.
    update public.schedule_tasks set start_date = start_date
      where after_task_id = new.id and start_date <= new.end_date;
  end if;
  return null;
end;
$$;
create trigger schedule_tasks_push after update on public.schedule_tasks
  for each row execute function public.push_dependent_tasks();
