-- Things to order ahead (windows, trusses, cabinets, switchgear). An order is an
-- ordinary to-do that also knows how many weeks the item takes to arrive and
-- which schedule task needs it, so everything that reads the list sees it.
--
-- The rules live here, so the app, the Claude connector and Jarvis all follow them:
--   * order by = the task's start date minus the weeks it takes to arrive
--   * when the schedule moves the task, the order-by date moves with it
--   * a task with no dates yet means no order-by date yet
--   * the name, date and job come from the order and the schedule, so they can't
--     be changed to something else from the to-do list
--   * once ordered (done), its date stays put

alter table public.todos add column if not exists order_item text;
alter table public.todos add column if not exists lead_weeks int;
alter table public.todos add column if not exists needed_for_task_id uuid references public.schedule_tasks(id) on delete set null;
-- The sub placing the order. Empty = we order it. It stays on our list either
-- way: when a sub orders, our to-do is to check that they did.
alter table public.todos add column if not exists order_sub_id uuid references public.subs(id) on delete set null;
alter table public.todos drop constraint if exists todos_order_check;
alter table public.todos add constraint todos_order_check check (
  (lead_weeks is null and order_item is null and needed_for_task_id is null and order_sub_id is null)
  or (lead_weeks between 1 and 104 and coalesce(btrim(order_item), '') <> '')
);
create index if not exists todos_needed_for_idx on public.todos (needed_for_task_id) where needed_for_task_id is not null;

create or replace function public.todos_order_ahead() returns trigger
language plpgsql set search_path = public as $$
declare
  v_project uuid;
  v_start date;
  v_due date;
  v_title text;
  v_sub text;
begin
  if new.lead_weeks is null then
    return new;
  end if;
  if new.parent_id is not null then
    raise exception '"%" is an order, so it can''t go under another task.', new.order_item;
  end if;
  if new.needed_for_task_id is not null then
    select project_id, start_date into v_project, v_start from public.schedule_tasks where id = new.needed_for_task_id;
    if new.project_id is distinct from v_project then
      raise exception '"%" is ordered for a task on another job''s schedule. Change it on that job''s Schedule page.', new.order_item;
    end if;
    v_due := v_start - new.lead_weeks * 7;
  end if;
  if new.order_sub_id is not null then
    select name into v_sub from public.subs where id = new.order_sub_id;
  end if;
  v_title := case when v_sub is null then 'Order: ' else 'Check that ' || v_sub || ' ordered: ' end || new.order_item;

  if tg_op = 'UPDATE' and (
    (new.due_date is distinct from old.due_date and new.due_date is distinct from v_due)
    or (new.title is distinct from old.title and new.title is distinct from v_title)
  ) then
    raise exception 'The name and date of "%" come from the job''s schedule. Change it under Order ahead on the Schedule page.', new.order_item;
  end if;

  new.title := v_title;
  if new.done_at is null then
    -- A new date beats a day it was put off to earlier.
    if tg_op = 'UPDATE' and v_due is distinct from old.due_date then
      new.planned_for := null;
    end if;
    new.due_date := v_due;
  elsif tg_op = 'UPDATE' then
    new.due_date := old.due_date;
  end if;
  return new;
end;
$$;

drop trigger if exists todos_order_ahead on public.todos;
create trigger todos_order_ahead before insert or update on public.todos
  for each row execute function public.todos_order_ahead();

-- The task moved: re-save its open orders, which works out their dates again.
-- Runs with the owner's rights so the dates follow whoever moved the task.
create or replace function public.schedule_moves_orders() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.todos set project_id = new.project_id
   where needed_for_task_id = new.id
     and (done_at is null or project_id is distinct from new.project_id);
  return null;
end;
$$;
revoke all on function public.schedule_moves_orders() from public;

drop trigger if exists schedule_moves_orders on public.schedule_tasks;
create trigger schedule_moves_orders after update on public.schedule_tasks
  for each row when (new.start_date is distinct from old.start_date or new.project_id is distinct from old.project_id)
  execute function public.schedule_moves_orders();
