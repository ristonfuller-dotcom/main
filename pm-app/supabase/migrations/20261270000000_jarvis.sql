-- Jarvis voice assistant (owner only): the conversation history, so Jarvis
-- remembers what was said across visits and devices. Each owner sees only
-- their own conversation. The words are sent to Anthropic (the brain) and the
-- replies to ElevenLabs (the voice) only when those keys are set on the server.
create table public.jarvis_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  page text,                         -- the page the owner was on, e.g. /projects/<id>/budget
  tools text[] not null default '{}', -- which Job Manager lookups Jarvis used for this reply
  created_at timestamptz not null default now()
);
create index jarvis_messages_user_idx on public.jarvis_messages (user_id, created_at);

alter table public.jarvis_messages enable row level security;
create policy jarvis_messages_own on public.jarvis_messages for all to authenticated
  using (user_id = auth.uid() and public.is_owner())
  with check (user_id = auth.uid() and public.is_owner());
