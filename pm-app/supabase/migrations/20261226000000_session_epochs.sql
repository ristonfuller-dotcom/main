-- "Sign out everywhere": each login carries a number. Every sign-in cookie
-- remembers the number it was made with; bumping it (password changed or
-- reset, the owner removes someone, or "Sign out on all devices") ends every
-- older sign-in at once. Only the server reads this table.
create table if not exists public.session_epochs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  epoch integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.session_epochs enable row level security;
revoke all on public.session_epochs from anon, authenticated;
