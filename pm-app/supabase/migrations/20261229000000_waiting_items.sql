-- "Waiting on" list: things an outside party (DNR, DEC, the bank, the
-- engineer, the borough) needs from us, or we need from them, so they stop
-- slipping between people.
--
-- Each item has ONE owner on our side (the person who has the ball), a due
-- date, who it's for, how to reach them, and a link to the email it came in.
-- The owner gets an email when they're handed an item, the day before it's
-- due, and every morning it's late (src/lib/waiting.ts). Every hand-off and
-- update is kept on the item's history, so nobody has to ask "who has this?".

create table public.waiting_items (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete set null,
  title text not null,                -- what's needed, in plain words
  details text,                       -- what it is and why it matters
  owner_id uuid references public.profiles(id) on delete set null,
  waiting_for text,                   -- who needs it, e.g. "DNR (water rights), Emily Martin"
  contact text,                       -- phone / email of that person
  link text,                          -- the email or page it came from
  due_date date,
  done_at timestamptz,
  done_by_name text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index waiting_items_open_idx on public.waiting_items (due_date) where done_at is null;
create index waiting_items_project_idx on public.waiting_items (project_id);
create index waiting_items_owner_idx on public.waiting_items (owner_id);

-- History: notes people add, plus hand-offs and date changes (added by the trigger).
create table public.waiting_item_notes (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.waiting_items(id) on delete cascade,
  body text not null,
  by_name text,
  created_at timestamptz not null default now()
);
create index waiting_item_notes_item_idx on public.waiting_item_notes (item_id, created_at);

alter table public.waiting_items enable row level security;
alter table public.waiting_item_notes enable row level security;
create policy waiting_items_staff on public.waiting_items for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy waiting_item_notes_staff on public.waiting_item_notes for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- Log hand-offs, due-date changes and done/reopened on the item's history.
create function public.track_waiting_item() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_me text := coalesce((select coalesce(nullif(full_name, ''), email) from public.profiles where id = auth.uid()), 'Someone');
  v_name text;
begin
  if tg_op = 'INSERT' then
    select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = new.owner_id;
    insert into public.waiting_item_notes (item_id, body, by_name)
    values (new.id, 'Added' || coalesce('. Owner: ' || v_name, '. No owner yet') || coalesce('. Due ' || to_char(new.due_date, 'Mon FMDD'), ''), v_me);
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id then
    select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = new.owner_id;
    insert into public.waiting_item_notes (item_id, body, by_name)
    values (new.id, 'Handed to ' || coalesce(v_name, 'nobody'), v_me);
  end if;
  if new.due_date is distinct from old.due_date then
    insert into public.waiting_item_notes (item_id, body, by_name)
    values (new.id, 'Due date ' || coalesce(to_char(old.due_date, 'Mon FMDD'), 'none') || ' → ' || coalesce(to_char(new.due_date, 'Mon FMDD'), 'none'), v_me);
  end if;
  if new.done_at is distinct from old.done_at then
    insert into public.waiting_item_notes (item_id, body, by_name)
    values (new.id, case when new.done_at is null then 'Reopened' else 'Done' end, v_me);
  end if;
  return new;
end $$;

create trigger waiting_item_history after insert or update on public.waiting_items
  for each row execute function public.track_waiting_item();
