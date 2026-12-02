-- QuickBooks Online link. Tokens are owner-only; the sync log says what was
-- sent so nothing is sent twice.

create table public.qbo_connection (
  id boolean primary key default true check (id),
  realm_id text not null,
  access_token text not null,
  refresh_token text not null,
  access_expires_at timestamptz not null,
  refresh_expires_at timestamptz,
  expense_account text not null default 'Job Materials & Subcontractors',
  income_item text not null default 'Construction',
  connected_at timestamptz not null default now()
);

create table public.qbo_links (
  entity text not null check (entity in ('sub_invoice', 'client_invoice', 'vendor', 'customer')),
  local_id text not null,
  qbo_id text,
  synced_at timestamptz,
  error text,
  primary key (entity, local_id)
);

alter table public.qbo_connection enable row level security;
alter table public.qbo_links enable row level security;
create policy qbo_connection_owner on public.qbo_connection for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
create policy qbo_links_staff on public.qbo_links for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- Staff may see whether QuickBooks is connected, without seeing the tokens.
create function public.qbo_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_staff() then null
    else coalesce((select jsonb_build_object('connected', true, 'realm_id', realm_id, 'connected_at', connected_at,
                     'expense_account', expense_account, 'income_item', income_item,
                     'refresh_expires_at', refresh_expires_at) from public.qbo_connection),
                  jsonb_build_object('connected', false)) end
$$;
revoke execute on function public.qbo_status() from public, anon;
grant execute on function public.qbo_status() to authenticated;
