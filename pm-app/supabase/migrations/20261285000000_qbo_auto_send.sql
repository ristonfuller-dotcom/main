-- Send an approved sub bill to QuickBooks right away. Off until the owner turns it on
-- in Settings, after one test bill has been checked in QuickBooks.
alter table public.qbo_connection add column auto_send_bills boolean not null default false;

create or replace function public.qbo_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_staff() then null
    else coalesce((select jsonb_build_object('connected', true, 'realm_id', realm_id, 'connected_at', connected_at,
                     'expense_account', expense_account, 'income_item', income_item,
                     'refresh_expires_at', refresh_expires_at, 'auto_send_bills', auto_send_bills) from public.qbo_connection),
                  jsonb_build_object('connected', false)) end
$$;
