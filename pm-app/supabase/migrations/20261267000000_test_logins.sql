-- Test logins: the owner's own test accounts (a test sub and a test client), which the
-- owner can look through without signing out (see src/lib/local/view-as.ts).
-- The owner registers each one explicitly; only the server writes this table.
create table public.test_logins (
  kind text primary key check (kind in ('sub', 'client')),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  added_by uuid not null references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.test_logins enable row level security;
create policy "owner reads test logins" on public.test_logins for select to authenticated using (public.is_owner());
revoke insert, update, delete on public.test_logins from authenticated, anon;

-- Check-ins from a test login record nothing and never email the owner.
create or replace function public.record_presence(p_path text, p_title text, p_seconds integer)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  r text;
  v public.visits%rowtype;
  is_new boolean := false;
  v_secs integer := least(greatest(coalesce(p_seconds, 0), 0), 60);
  v_path text := left(coalesce(nullif(p_path, ''), '/'), 300);
  v_title text := left(p_title, 200);
begin
  if uid is null then return null; end if;
  select role::text into r from public.profiles where id = uid;
  if r is null or r = 'pending' then return null; end if;
  -- The owner looking through a test login isn't a real visit: no activity, no alert.
  if exists (select 1 from public.test_logins where user_id = uid) then return null; end if;

  -- One check-in at a time per person, so two tabs can't start two visits.
  perform pg_advisory_xact_lock(hashtextextended('presence:' || uid::text, 0));

  select * into v from public.visits
   where user_id = uid and last_seen_at > now() - interval '15 minutes'
   order by last_seen_at desc limit 1;

  if v.id is null then
    insert into public.visits (user_id, role, current_page) values (uid, r, coalesce(v_title, v_path)) returning * into v;
    is_new := true;
    v_secs := 0;
    -- Keep 90 days.
    delete from public.visits where last_seen_at < now() - interval '90 days';
    delete from public.sign_ins where at < now() - interval '90 days';
  else
    v_secs := least(v_secs, greatest(0, floor(extract(epoch from now() - v.started_at))::integer - v.active_seconds));
    update public.visits
       set last_seen_at = now(), active_seconds = active_seconds + v_secs, current_page = coalesce(v_title, v_path)
     where id = v.id;
  end if;

  insert into public.visit_pages as p (visit_id, path, title, active_seconds)
  values (v.id, v_path, v_title, v_secs)
  on conflict (visit_id, path) do update
     set last_at = now(), title = coalesce(excluded.title, p.title), active_seconds = p.active_seconds + excluded.active_seconds;

  return json_build_object(
    'visit_id', v.id,
    'is_new', is_new,
    'role', r,
    'alert_due', r = 'sub' and v.alerted_at is null and v.started_at > now() - interval '10 minutes'
  );
end;
$$;
