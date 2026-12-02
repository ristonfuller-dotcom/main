-- One-time sign-in links for the online (Railway) version, which runs on the
-- built-in database instead of Supabase Auth. Only the server reads these:
-- row-level security is on with no policies, so app users can't see them.
create table if not exists public.login_tokens (
  token_hash text primary key,
  email text not null,
  next_path text,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.login_tokens enable row level security;
revoke all on public.login_tokens from anon, authenticated;
