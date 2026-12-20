-- Talk to Jarvis: every question the owner asks, what Jarvis answered, and what it
-- cost, so the app can hold the daily question limit and the monthly spending cap.
-- Written only by the server (as admin); only the owner can read it.

create table public.jarvis_questions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  asked_at timestamptz not null default now(),
  -- 'voice' or 'typed'
  how text not null,
  question text,
  answer text,
  spoken text,
  -- Tool names Jarvis used to look things up, in order.
  tools text[] not null default '{}',
  -- 'started', 'answered' or 'failed'
  status text not null default 'started',
  error text,
  -- Estimated cost in US cents (Claude tokens + ElevenLabs characters), for the monthly cap.
  cost_cents numeric(10, 2) not null default 0,
  ms integer
);
create index jarvis_questions_user_asked_idx on public.jarvis_questions (user_id, asked_at desc);

alter table public.jarvis_questions enable row level security;
create policy "owner reads jarvis questions" on public.jarvis_questions for select to authenticated using (public.is_owner());
revoke insert, update, delete on public.jarvis_questions from authenticated, anon;
