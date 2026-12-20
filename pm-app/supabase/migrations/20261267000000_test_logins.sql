-- Test logins: the owner's own test accounts (a test sub and a test client), which the
-- owner can look through without signing out (see src/lib/local/view-as.ts).
-- The owner registers each one explicitly; only the server writes this table.
create table public.test_logins (
  kind text primary key check (kind in ('sub', 'client')),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  -- The exact sub or client record it was registered for: the login must stay linked to it.
  record_id uuid not null,
  added_by uuid not null references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.test_logins enable row level security;
create policy "owner reads test logins" on public.test_logins for select to authenticated using (public.is_owner());
revoke insert, update, delete on public.test_logins from authenticated, anon;
