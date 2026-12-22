-- Jarvis morning briefing: one per owner per workday, so it plays once a day
-- across every device (PC, phone). The script is kept so "replay" says the
-- same thing, and the facts it was built from are kept for checking.
create table public.jarvis_briefings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  day date not null,                 -- Alaska date
  script text not null,
  facts jsonb not null default '{}',
  played_at timestamptz,             -- set when it starts playing (or is skipped) on any device
  skipped boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, day)
);
alter table public.jarvis_briefings enable row level security;
create policy jarvis_briefings_own on public.jarvis_briefings for all to authenticated
  using (user_id = auth.uid() and public.is_owner())
  with check (user_id = auth.uid() and public.is_owner());

-- Where the weather comes from (Settings). Wasilla unless changed.
alter table public.company_settings
  add column weather_place text not null default 'Wasilla',
  add column weather_lat numeric not null default 61.5814 check (weather_lat between 15 and 72),
  add column weather_lon numeric not null default -149.4394 check (weather_lon between -180 and -60),
  add column briefing_on boolean not null default true;
