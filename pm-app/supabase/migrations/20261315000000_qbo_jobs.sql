-- Every job's bills and client invoices go to QuickBooks, new jobs included. The rare
-- exception (a test job) is named here by the owner in Settings.
alter table public.qbo_connection add column left_out_job_ids uuid[] not null default '{}';

-- Tests never go into the real books: the owner's registered test logins, and any sub or
-- client on one of an owner's own "+" addresses (same rule as isOwnerAlias in view-as.ts).
create or replace function public.qbo_test_records() returns table (kind text, id uuid)
language sql stable security definer set search_path = public as $$
  select r.kind, r.id
    from (select 'sub' as kind, s.id, s.name, lower(trim(s.email)) as email from public.subs s
          union all
          select 'client', c.id, c.name, lower(trim(c.email)) from public.clients c) r
   where exists (select 1 from public.test_logins t where t.kind = r.kind and t.record_id = r.id)
      or lower(trim(r.name)) in ('test sub', 'test owner')
      or (split_part(r.email, '@', 1) like '%+%' and exists (
           select 1 from public.profiles p join auth.users u on u.id = p.id
            where p.role = 'owner'
              and lower(split_part(u.email, '@', 2)) = split_part(r.email, '@', 2)
              and lower(split_part(split_part(u.email, '@', 1), '+', 1)) = split_part(r.email, '+', 1)))
$$;
revoke all on function public.qbo_test_records() from public, anon, authenticated;

create or replace function public.qbo_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not public.is_staff() then null
    else coalesce((select jsonb_build_object('connected', true, 'connected_at', connected_at,
                     'expense_account', expense_account, 'income_item', income_item,
                     'refresh_expires_at', refresh_expires_at, 'auto_send_bills', auto_send_bills,
                     'costs_from', costs_from, 'costs_pulled_at', costs_pulled_at,
                     'left_out_job_ids', left_out_job_ids) from public.qbo_connection),
                  jsonb_build_object('connected', false, 'left_out_job_ids', '[]'::jsonb))
      || jsonb_build_object(
           'test_sub_ids', (select coalesce(jsonb_agg(id), '[]') from public.qbo_test_records() where kind = 'sub'),
           'test_job_ids', (select coalesce(jsonb_agg(p.id), '[]') from public.projects p
                             where p.client_id in (select id from public.qbo_test_records() where kind = 'client'))) end
$$;
