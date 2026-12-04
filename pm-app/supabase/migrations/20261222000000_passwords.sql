-- Email + password sign-in for the online version. Passwords are stored only
-- as scrypt hashes. Only the server reads this table: row-level security is
-- on with no policies, so app users can't see it.
create table if not exists public.login_passwords (
  email text primary key check (email = lower(email)),
  password_hash text not null,
  updated_at timestamptz not null default now()
);
alter table public.login_passwords enable row level security;
revoke all on public.login_passwords from anon, authenticated;

-- A link is either a plain sign-in link (from a sub email or invite) or a
-- "set your password" link (forgot password, or the owner's reset).
alter table public.login_tokens add column if not exists purpose text not null default 'signin';
