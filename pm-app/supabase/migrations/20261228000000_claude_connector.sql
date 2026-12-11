-- Claude connector: the sign-in (OAuth) records that let Claude read Job
-- Manager as the person who tapped Allow, and a log of every call it makes.
-- Only the server reads these: row-level security is on with no policies, the
-- same as login_tokens, so app users can't see them. Tokens and codes are
-- stored as SHA-256 hashes, never as the values themselves.

-- An app that registered itself to ask for access (Claude does this on its own).
create table if not exists public.oauth_clients (
  client_id text primary key,
  client_name text,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

-- A one-time code, made when someone taps Allow. Works once, for 10 minutes.
create table if not exists public.oauth_codes (
  code_hash text primary key,
  client_id text not null references public.oauth_clients(client_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- One connection: a person who said Allow to an app. Settings lists these, with Revoke.
create table if not exists public.oauth_grants (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references public.oauth_clients(client_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  scope text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists oauth_grants_user_idx on public.oauth_grants (user_id);

-- Access tokens (1 hour) and refresh tokens (60 days, replaced on every use).
create table if not exists public.oauth_tokens (
  token_hash text primary key,
  grant_id uuid not null references public.oauth_grants(id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists oauth_tokens_grant_idx on public.oauth_tokens (grant_id);

-- Every call Claude makes: which tool, with what, and how it went.
create table if not exists public.mcp_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  grant_id uuid references public.oauth_grants(id) on delete set null,
  user_id uuid,
  tool text not null,
  args jsonb,
  ok boolean not null,
  error text,
  ms int
);
create index if not exists mcp_audit_at_idx on public.mcp_audit (at desc);

alter table public.oauth_clients enable row level security;
alter table public.oauth_codes enable row level security;
alter table public.oauth_grants enable row level security;
alter table public.oauth_tokens enable row level security;
alter table public.mcp_audit enable row level security;
revoke all on public.oauth_clients, public.oauth_codes, public.oauth_grants, public.oauth_tokens, public.mcp_audit from anon, authenticated;
revoke all on sequence public.mcp_audit_id_seq from anon, authenticated;
