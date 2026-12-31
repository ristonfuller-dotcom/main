-- "Sign out on all devices": each login has a number, and every sign-in cookie
-- remembers the number it was made with. Raising it (new password, access taken
-- away, a restored backup, or the button in Settings) ends every older sign-in.
-- No row means 0, which is also what cookies made before this count as, so adding
-- this signs nobody out. Only the server reads this table.
create table if not exists public.session_epochs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  epoch bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.session_epochs enable row level security;
revoke all on public.session_epochs from anon, authenticated;
