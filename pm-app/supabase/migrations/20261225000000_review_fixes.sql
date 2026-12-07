-- Fixes from the December 2026 code review.

-- 1. The email log (Settings > Emails) kept each sub's working sign-in link
--    in the copy of the email. Anyone on the team could open it and get into
--    that sub's portal. New emails are logged without it; hide the old ones.
update public.email_log
   set body = regexp_replace(body, '\S*/auth/link\?t=[A-Za-z0-9_-]+', '(sign-in link)', 'g')
 where body ~ '/auth/link\?t=';

-- 2. A waiver a sub uploads follows the same rules as one signed in the
--    portal: the unconditional one only after the invoice is paid, and an
--    invoice never steps back from unconditional to conditional.
create or replace function public.sub_set_waiver(p_invoice_id uuid, p_kind text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_status public.sub_invoice_status;
begin
  if p_kind not in ('conditional', 'unconditional') then
    raise exception 'Pick conditional or unconditional.';
  end if;
  select status into v_status from public.sub_invoices
   where id = p_invoice_id and sub_id = public.my_sub_id() and status <> 'rejected'
   for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if p_kind = 'unconditional' and v_status <> 'paid' then
    raise exception 'Send the unconditional waiver only after you''ve been paid. Before that, send the conditional one.';
  end if;
  update public.sub_invoices
     set waiver_status = case when waiver_status = 'unconditional' then 'unconditional' else p_kind end
   where id = p_invoice_id;
end;
$$;

-- 3. Money and last daily log per job, added up in the database. The Today
--    page used to load every cost line of every job to add them up itself.
--    security_invoker: each person only sees the jobs they could see anyway.
create or replace view public.project_totals with (security_invoker = true) as
select p.id as project_id,
       coalesce((select sum(b.budgeted_cost) from public.budget_lines b where b.project_id = p.id), 0) as budgeted,
       coalesce((select sum(c.amount) from public.cost_entries c where c.project_id = p.id), 0) as spent,
       (select max(d.log_date) from public.daily_logs d where d.project_id = p.id) as last_log
  from public.projects p;

revoke all on public.project_totals from public, anon;
grant select on public.project_totals to authenticated;

-- daily_logs already has (project_id, log_date); budget_lines and
-- cost_entries already have project_id indexes.
