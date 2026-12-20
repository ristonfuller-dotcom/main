-- Sign-in activity: who is on now, who has signed in, how long they stayed and
-- what they looked at. Only the owner can see it. Kept 90 days.
--
-- A visit is a stretch of use with no gap over 15 minutes. While a page is open
-- and on screen, the browser checks in once a minute (record_presence), adding
-- the seconds it was actually on screen.

create table public.visits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null,
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  active_seconds integer not null default 0,
  current_page text,
  -- Set once when the owner was told about this visit, so two tabs can't both tell them.
  alerted_at timestamptz
);
create index visits_user_last_idx on public.visits (user_id, last_seen_at desc);
create index visits_last_idx on public.visits (last_seen_at desc);

create table public.visit_pages (
  visit_id uuid not null references public.visits (id) on delete cascade,
  path text not null,
  title text,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  active_seconds integer not null default 0,
  primary key (visit_id, path)
);

-- Real sign-ins (password, email link or the PC's no-password sign-in), apart from visits.
create table public.sign_ins (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  how text not null
);
create index sign_ins_at_idx on public.sign_ins (at desc);

-- Owner's choice: email me when a sub starts a visit. Off until turned on.
alter table public.company_settings add column if not exists email_on_sub_visit boolean not null default false;

alter table public.visits enable row level security;
alter table public.visit_pages enable row level security;
alter table public.sign_ins enable row level security;
revoke all on public.visits, public.visit_pages, public.sign_ins from anon, authenticated;
grant select on public.visits, public.visit_pages, public.sign_ins to authenticated;
create policy visits_owner_read on public.visits for select to authenticated using (public.is_owner());
create policy visit_pages_owner_read on public.visit_pages for select to authenticated using (public.is_owner());
create policy sign_ins_owner_read on public.sign_ins for select to authenticated using (public.is_owner());

-- The signed-in person checks in. Identity and role come from the session, never from the browser.
-- p_seconds: seconds this page was on screen since its last check-in (at most 60 a call). The visit's
-- total can never pass the real time since it started, however often the browser checks in.
-- Returns the visit, whether it just started, and whether the owner still needs telling (a sub's visit
-- in its first 10 minutes that nobody has claimed the alert for yet).
create function public.record_presence(p_path text, p_title text, p_seconds integer)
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
revoke all on function public.record_presence(text, text, integer) from public, anon;
grant execute on function public.record_presence(text, text, integer) to authenticated;

-- Claim the "tell the owner" for a visit. True only for the first caller, and only for a sub's visit.
create function public.claim_visit_alert(p_visit uuid)
returns boolean
language sql security definer set search_path = public, pg_temp as $$
  update public.visits set alerted_at = now()
   where id = p_visit and user_id = auth.uid() and role = 'sub' and alerted_at is null
  returning true
$$;
revoke all on function public.claim_visit_alert(uuid) from public, anon;
grant execute on function public.claim_visit_alert(uuid) to authenticated;

-- The alert email failed: let a later check-in try again.
create function public.release_visit_alert(p_visit uuid)
returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.visits set alerted_at = null where id = p_visit and user_id = auth.uid()
$$;
revoke all on function public.release_visit_alert(uuid) from public, anon;
grant execute on function public.release_visit_alert(uuid) to authenticated;
