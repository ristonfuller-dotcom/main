-- Subs answer for their dates with one tap: "Yes, I'll be there" or "Can't make it".
--
-- One row per task holds the last answer AND the exact dates and sub it was for.
-- An answer only counts while the task still has that sub and those dates, so
-- when a date moves (by hand, a push, or a task it waits on) it needs an answer
-- again. Nothing has to reset it. See src/lib/task-answers.ts.
create table public.task_date_answers (
  task_id uuid primary key references public.schedule_tasks(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  start_date date not null,
  end_date date not null,
  can_make_it boolean not null,
  note text,
  -- True when the office marked it after hearing from the sub (a call or text).
  by_office boolean not null default false,
  answered_by uuid default auth.uid(),
  answered_at timestamptz not null default now()
);
create index task_date_answers_sub_idx on public.task_date_answers (sub_id);
alter table public.task_date_answers enable row level security;
-- Read only: answers are written by answer_task_dates() below.
create policy task_date_answers_staff on public.task_date_answers for select to authenticated
  using (public.is_staff());
create policy task_date_answers_sub on public.task_date_answers for select to authenticated
  using (sub_id = public.my_sub_id());

-- p_start and p_end are the dates that were on the screen. If the task moved
-- since, the answer is refused, so nobody says yes to dates they didn't see.
create function public.answer_task_dates(p_task_id uuid, p_start date, p_end date, p_can_make_it boolean, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_t public.schedule_tasks;
  v_staff boolean := public.is_staff();
begin
  if p_can_make_it is null then
    raise exception 'Say if the dates work or not.';
  end if;
  -- Locked, so a date can't move while the answer is being saved.
  select * into v_t from public.schedule_tasks where id = p_task_id for update;
  if not found or (not v_staff and v_t.sub_id is distinct from public.my_sub_id()) then
    raise exception 'That work isn''t on your schedule anymore.';
  end if;
  if v_t.sub_id is null then
    raise exception 'Pick the sub for this task first.';
  end if;
  if v_t.status = 'done' then
    raise exception 'That work is already marked done.';
  end if;
  if v_t.start_date is null or v_t.start_date is distinct from p_start or v_t.end_date is distinct from p_end then
    raise exception 'The dates for % just changed. Look at the new dates and answer again.', v_t.name;
  end if;
  insert into public.task_date_answers as a (task_id, sub_id, start_date, end_date, can_make_it, note, by_office)
  values (v_t.id, v_t.sub_id, v_t.start_date, v_t.end_date, p_can_make_it, nullif(left(trim(p_note), 300), ''), v_staff)
  on conflict (task_id) do update
    set sub_id = excluded.sub_id, start_date = excluded.start_date, end_date = excluded.end_date,
        can_make_it = excluded.can_make_it, note = excluded.note, by_office = excluded.by_office,
        answered_by = auth.uid(), answered_at = now();
end;
$$;
revoke execute on function public.answer_task_dates(uuid, date, date, boolean, text) from public, anon;
grant execute on function public.answer_task_dates(uuid, date, date, boolean, text) to authenticated;
