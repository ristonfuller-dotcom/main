-- Main tasks with subtasks on the to-do list. A subtask is an ordinary list
-- item with a parent, so it keeps its own dates, notes and Done, and everything
-- that reads the list still sees it. One level deep only.
--
-- The rules live here, so the app, the Claude connector and Jarvis all follow them:
--   * a subtask is always on the same job as its main task and moves with it
--   * a main task can't be marked done while a subtask is still open
--   * reopening a subtask, or adding an open one, reopens its main task
--   * deleting a main task keeps its subtasks, as items of their own

alter table public.todos add column if not exists parent_id uuid references public.todos(id) on delete set null;
create index if not exists todos_parent_idx on public.todos (parent_id) where parent_id is not null;

create or replace function public.todos_subtask_rules() returns trigger
language plpgsql set search_path = public as $$
declare
  p public.todos%rowtype;
  v_open int;
begin
  if new.parent_id is not null then
    if new.parent_id = new.id then
      raise exception 'An item can''t be its own subtask.';
    end if;
    select * into p from public.todos where id = new.parent_id for update;
    if not found then
      raise exception 'That main task is no longer on the list.';
    end if;
    if p.parent_id is not null then
      raise exception '"%" is a subtask itself, so it can''t have subtasks.', p.title;
    end if;
    if p.assigned_sub_id is not null then
      raise exception '"%" is assigned to a sub, so it can''t be a main task.', p.title;
    end if;
    if exists (select 1 from public.todos where parent_id = new.id) then
      raise exception '"%" has subtasks of its own, so it can''t go under another task.', new.title;
    end if;
    if tg_op = 'UPDATE' and new.parent_id is not distinct from old.parent_id
       and new.project_id is distinct from old.project_id
       and new.project_id is distinct from p.project_id then
      raise exception 'This is a subtask of "%". Move the main task, or take this one out from under it first.', p.title;
    end if;
    new.project_id := p.project_id;
    if new.done_at is null and p.done_at is not null then
      update public.todos set done_at = null, done_by_name = null where id = p.id;
    end if;
  end if;

  if tg_op = 'UPDATE' and new.done_at is not null and old.done_at is null then
    select count(*) into v_open from public.todos where parent_id = new.id and done_at is null;
    if v_open > 0 then
      raise exception '"%" still has % open subtask%. Finish or remove % first.',
        new.title, v_open, case when v_open = 1 then '' else 's' end, case when v_open = 1 then 'it' else 'them' end;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists todos_subtask_rules on public.todos;
create trigger todos_subtask_rules before insert or update of parent_id, project_id, done_at on public.todos
  for each row execute function public.todos_subtask_rules();

-- Move a main task to another job and its subtasks go along.
create or replace function public.todos_move_subtasks() returns trigger
language plpgsql set search_path = public as $$
begin
  update public.todos set project_id = new.project_id
   where parent_id = new.id and project_id is distinct from new.project_id;
  return null;
end;
$$;

drop trigger if exists todos_move_subtasks on public.todos;
create trigger todos_move_subtasks after update of project_id on public.todos
  for each row when (new.project_id is distinct from old.project_id)
  execute function public.todos_move_subtasks();
