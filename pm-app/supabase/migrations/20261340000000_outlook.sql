-- Outlook connection, read-only: once an hour the app looks at new mail for each
-- owner who connected, and keeps the emails that need something on the to-do list.
--
-- Nothing from the mailbox is kept here except which conversations were looked at.
-- What goes on the list is a "Waiting on" item, as before (20261276000000).

-- No policies on these three on purpose: only the server reads them, never a signed-in person.
create table public.outlook_connections (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  ms_user_id text not null,
  email text,
  access_token text not null,          -- both encrypted (src/lib/qbo-secret.ts)
  refresh_token text not null,
  access_expires_at timestamptz not null,
  connected_at timestamptz not null default now(),
  read_through timestamptz not null,   -- mail up to here has been looked at
  checking_since timestamptz,          -- a check is running now
  checked_at timestamptz,              -- the last check that finished
  skip_property boolean not null default true, -- leave out leases, tenants and rent
  problem text check (problem in ('sign_in', 'key', 'cap', 'ai_off', 'error'))
);
alter table public.outlook_connections enable row level security;

-- Conversations already looked at, up to which message, so none is paid for twice.
create table public.outlook_seen (
  user_id uuid not null references public.profiles(id) on delete cascade,
  conversation_id text not null,
  last_at timestamptz not null,
  tries int not null default 0,        -- failed attempts at the message after last_at
  updated_at timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
alter table public.outlook_seen enable row level security;

-- What each question to Claude cost, for the monthly cap. No mail in here.
create table public.outlook_ai_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  at timestamptz not null default now(),
  cost_cents numeric(10, 3) not null
);
create index outlook_ai_calls_at_idx on public.outlook_ai_calls (at);
alter table public.outlook_ai_calls enable row level security;

-- Whose mailbox an email item came from. They keep seeing it after handing it to someone.
alter table public.waiting_items
  add column email_user uuid references public.profiles(id) on delete set null,
  add column email_had uuid[] not null default '{}';  -- who had it before, so they can pass it on or back
update public.waiting_items set email_user = coalesce(created_by, owner_id) where email_key is not null
  and exists (select 1 from public.profiles p where p.id = coalesce(created_by, owner_id));

-- Mail is private to the person: being an owner no longer shows you everyone's. An email
-- item is seen by the person whose mailbox it is, whoever has it or had it, and whoever
-- wrote the item in the first place (when an email was tied to one already on the list).
create function public.remember_email_holder() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.owner_id is not null and not old.owner_id = any(new.email_had) then
    new.email_had := new.email_had || old.owner_id;
  end if;
  return new;
end $$;
create trigger waiting_items_email_holder before update on public.waiting_items
  for each row when (new.email_key is not null and new.owner_id is distinct from old.owner_id) execute function public.remember_email_holder();

drop policy waiting_items_staff on public.waiting_items;
create policy waiting_items_staff on public.waiting_items for all to authenticated
  using (public.is_staff() and (email_key is null or auth.uid() in (owner_id, email_user, created_by) or auth.uid() = any(email_had)))
  with check (public.is_staff() and (email_key is null or auth.uid() in (owner_id, email_user, created_by) or auth.uid() = any(email_had)));

-- Deleting an email item means "not this one": only a newer message can bring it back.
create function public.outlook_skip_deleted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.profiles where id = old.email_user) then
    insert into public.outlook_seen (user_id, conversation_id, last_at) values (old.email_user, old.email_key, now())
    on conflict (user_id, conversation_id) do update set last_at = greatest(outlook_seen.last_at, excluded.last_at), tries = 0, updated_at = now();
  end if;
  return old;
end $$;
revoke execute on function public.outlook_skip_deleted() from public, anon, authenticated;
create trigger waiting_items_skip_deleted_email after delete on public.waiting_items
  for each row when (old.email_key is not null) execute function public.outlook_skip_deleted();
