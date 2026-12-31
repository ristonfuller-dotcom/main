-- The jobs whose books are kept in QuickBooks. Only their bills and client invoices go
-- over, so jobs still in Yardi aren't entered twice. The owner picks them in Settings;
-- none picked means nothing is sent.
alter table public.qbo_connection add column job_ids uuid[] not null default '{}';

create or replace function public.qbo_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_staff() then null
    else coalesce((select jsonb_build_object('connected', true, 'connected_at', connected_at,
                     'expense_account', expense_account, 'income_item', income_item,
                     'refresh_expires_at', refresh_expires_at, 'auto_send_bills', auto_send_bills,
                     'costs_from', costs_from, 'costs_pulled_at', costs_pulled_at,
                     'job_ids', job_ids) from public.qbo_connection),
                  jsonb_build_object('connected', false)) end
$$;
