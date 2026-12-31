-- Extra work from subs, two ways in and one record out (a change order on the
-- sub's contract):
--   1. On an invoice. The sub says how much of the bill is extra work and why.
--      Approving the invoice approves the extra too: the contract, the budget
--      and the job cost all move together. The office can also approve the
--      invoice without the extra, or send the whole thing back.
--   2. Before the invoice. The sub asks, the office says yes or no, and a yes
--      raises the contract so they can bill it like anything else.

alter table public.sub_invoices
  -- Part of amount that isn't in the contract until this bill is approved.
  add column extra_amount numeric(12,2) not null default 0,
  add column extra_reason text,
  add column extra_denied_amount numeric(12,2),
  add column extra_denied_reason text,
  add column extra_change_order_id uuid references public.change_orders(id) on delete set null,
  add constraint sub_invoices_extra_check check (extra_amount >= 0 and extra_amount <= amount);

create table public.sub_extra_requests (
  id uuid primary key default gen_random_uuid(),
  subcontract_id uuid not null references public.subcontracts(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  reason text not null check (length(trim(reason)) > 0),
  status text not null default 'open' check (status in ('open', 'approved', 'denied', 'withdrawn')),
  answer_note text,
  change_order_id uuid references public.change_orders(id) on delete set null,
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create index sub_extra_requests_contract_idx on public.sub_extra_requests (subcontract_id);
create index sub_extra_requests_open_idx on public.sub_extra_requests (project_id) where status = 'open';
alter table public.sub_extra_requests enable row level security;
-- Read-only through the API: the functions below do every write.
create policy sub_extra_requests_staff on public.sub_extra_requests for select to authenticated using (public.is_staff());
create policy sub_extra_requests_sub on public.sub_extra_requests for select to authenticated using (sub_id = public.my_sub_id());
revoke all on public.sub_extra_requests from anon;
grant select on public.sub_extra_requests to authenticated;

-- The photo or PDF behind a request.
alter table public.documents add column extra_request_id uuid references public.sub_extra_requests(id) on delete cascade;
create index documents_extra_request_idx on public.documents (extra_request_id);
create policy documents_sub_extra_read on public.documents for select to authenticated
  using (extra_request_id is not null and exists (
    select 1 from public.sub_extra_requests r where r.id = documents.extra_request_id and r.sub_id = public.my_sub_id()));
create policy documents_sub_extra_add on public.documents for insert to authenticated
  with check (
    uploaded_by = auth.uid() and doc_kind = 'file' and extra_request_id is not null
    and cost_entry_id is null and sub_invoice_id is null and sub_id is null and scope_id is null
    and sub_bid_id is null and equipment_id is null and daily_log_id is null and not shared_with_client
    and exists (select 1 from public.sub_extra_requests r
                where r.id = documents.extra_request_id and r.sub_id = public.my_sub_id()
                  and r.project_id = documents.project_id and r.status = 'open'));

-- ---------------------------------------------------------------------------
-- The change order behind approved extra work (internal: called below only)
-- ---------------------------------------------------------------------------
create function public.add_sub_extra(p_subcontract_id uuid, p_amount numeric, p_reason text, p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_who text;
  v_co uuid;
begin
  if not public.is_staff() then
    raise exception 'Contract not found';
  end if;
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  select coalesce(nullif(trim(full_name), ''), email) into v_who from public.profiles where id = auth.uid();
  insert into public.change_orders (project_id, title, description, subcontract_id, sub_change, cost_change, budget_line_id)
  values (v_c.project_id, trim(p_reason), p_note, v_c.id, p_amount,
          -- The budget follows the sub's price when the contract has a budget line.
          case when v_c.budget_line_id is null then 0 else p_amount end, v_c.budget_line_id)
  returning id into v_co;
  perform public.approve_change_order(v_co, coalesce(v_who, 'Office') || ' (sub extra work)');
  return v_co;
end;
$$;
revoke execute on function public.add_sub_extra(uuid, numeric, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Extra work on an invoice
-- ---------------------------------------------------------------------------
drop function public.submit_sub_invoice(uuid, text, date, numeric, text, date, date, date);
create function public.submit_sub_invoice(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text,
  p_due_date date default null, p_period_from date default null, p_period_to date default null,
  p_extra_amount numeric default 0, p_extra_reason text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_billed numeric;
  v_left numeric;
  v_amount numeric := round(p_amount, 2);
  v_extra numeric := round(coalesce(p_extra_amount, 0), 2);
  v_id uuid;
  v_missing text[];
begin
  -- Locked, so two bills sent at once can't both use the same money.
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  if not found or (v_c.sub_id is distinct from public.my_sub_id() and not public.is_staff()) then
    raise exception 'Contract not found';
  end if;
  if not public.is_staff() and coalesce((select require_paperwork from public.company_settings limit 1), true) then
    v_missing := public.sub_paperwork_missing(v_c.sub_id);
    if coalesce(array_length(v_missing, 1), 0) > 0 then
      raise exception 'Please update your paperwork before sending an invoice. Still needed: %.', array_to_string(v_missing, '; ');
    end if;
  end if;
  if nullif(trim(p_invoice_no), '') is null and not public.is_staff() then
    raise exception 'Enter your invoice number.';
  end if;
  if nullif(trim(p_invoice_no), '') is not null and exists (
    select 1 from public.sub_invoices
     where sub_id = v_c.sub_id and status <> 'rejected'
       and lower(trim(invoice_no)) = lower(trim(p_invoice_no))
  ) then
    raise exception 'Invoice # % was already sent. Use a new invoice number, or ask about the first one.', trim(p_invoice_no);
  end if;
  if p_period_from is not null and p_period_to is not null and p_period_to < p_period_from then
    raise exception 'The work period ends before it starts.';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Enter the invoice amount.';
  end if;
  if v_extra < 0 then
    raise exception 'Enter how much of this invoice is extra work.';
  end if;
  if v_extra > v_amount then
    raise exception 'The extra work can''t be more than the whole invoice.';
  end if;
  if v_extra > 0 and nullif(trim(p_extra_reason), '') is null then
    raise exception 'Say what the extra work was.';
  end if;
  if v_extra > 0 and exists (
    select 1 from public.sub_extra_requests where subcontract_id = v_c.id and status = 'open' and amount = v_extra
  ) then
    raise exception 'You already asked about % of extra work on this contract. Wait for the answer, or take that request back on the contract page and bill it here.',
      to_char(v_extra, 'FM$999,999,990.00');
  end if;
  -- Extra work still waiting for approval isn't in the contract yet, so it doesn't use any of it up.
  select coalesce(sum(amount - case when status = 'submitted' then extra_amount else 0 end), 0) into v_billed
    from public.sub_invoices
    where subcontract_id = v_c.id and status <> 'rejected' and not is_retainage_release;
  v_left := greatest(v_c.amount - v_billed, 0);
  if v_amount - v_extra > v_left then
    raise exception 'That is more than what is left on this contract (%). If % of it is extra work, answer Yes to the extra work question.',
      to_char(v_left, 'FM$999,999,990.00'), to_char(v_amount - v_left, 'FM$999,999,990.00');
  end if;
  insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, description,
                                   due_date, period_from, period_to, extra_amount, extra_reason)
  values (v_c.id, v_c.sub_id, v_c.project_id, nullif(trim(p_invoice_no), ''), coalesce(p_invoice_date, current_date),
          v_amount, nullif(trim(p_description), ''), p_due_date, p_period_from, p_period_to,
          v_extra, case when v_extra > 0 then trim(p_extra_reason) end)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.submit_sub_invoice(uuid, text, date, numeric, text, date, date, date, numeric, text) from public, anon;
grant execute on function public.submit_sub_invoice(uuid, text, date, numeric, text, date, date, date, numeric, text) to authenticated;

-- Approve: waiver rule, extra work (or not), retainage, then the job cost.
-- p_deny_extra_reason approves only the contract part: the bill drops to that
-- amount before anything is recorded, so the job cost, the lien waiver and
-- QuickBooks all see the approved amount.
drop function public.approve_sub_invoice(uuid);
create function public.approve_sub_invoice(p_invoice_id uuid, p_deny_extra_reason text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub text;
  v_cat text;
  v_cost uuid;
  v_co uuid;
  v_require boolean;
  v_ret boolean;
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status <> 'submitted' then
    raise exception 'Only a new invoice can be approved.';
  end if;
  select coalesce(require_waiver, false), coalesce(retainage_enabled, false) into v_require, v_ret from public.company_settings limit 1;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select name into v_sub from public.subs where id = v_inv.sub_id;
  if v_require and v_inv.waiver_status = 'none'
     and not exists (select 1 from public.documents where sub_invoice_id = p_invoice_id and doc_kind = 'waiver') then
    raise exception '% invoice % has no lien waiver yet. Add one, or turn off the waiver rule in Settings.',
      v_sub, coalesce(v_inv.invoice_no, '');
  end if;

  if p_deny_extra_reason is not null then
    if v_inv.extra_amount <= 0 then
      raise exception 'This invoice has no extra work on it.';
    end if;
    if nullif(trim(p_deny_extra_reason), '') is null then
      raise exception 'Say why the extra isn''t approved. The sub sees it.';
    end if;
    if v_inv.extra_amount >= v_inv.amount then
      raise exception 'This whole invoice is extra work. Reject it instead.';
    end if;
    -- A waiver already given is for the old amount: keep an uploaded one as a
    -- plain file (a signed one is dropped by its own trigger) and ask again.
    update public.documents set doc_kind = 'file' where sub_invoice_id = p_invoice_id and doc_kind = 'waiver';
    update public.sub_invoices
       set amount = amount - extra_amount, extra_amount = 0, waiver_status = 'none',
           extra_denied_amount = extra_amount, extra_denied_reason = trim(p_deny_extra_reason)
     where id = p_invoice_id
     returning * into v_inv;
  elsif v_inv.extra_amount > 0 then
    v_co := public.add_sub_extra(v_c.id, v_inv.extra_amount, v_inv.extra_reason,
      'Billed on invoice ' || coalesce('#' || v_inv.invoice_no, 'dated ' || to_char(v_inv.invoice_date, 'FMMon FMDD, YYYY')));
  end if;

  select coalesce(category, name) into v_cat from public.budget_lines where id = v_c.budget_line_id;
  insert into public.cost_entries (project_id, budget_line_id, entry_date, vendor, invoice_no, description, category, amount, source)
  values (v_inv.project_id, v_c.budget_line_id, v_inv.invoice_date, v_sub, v_inv.invoice_no,
          coalesce(v_inv.description, v_c.title), coalesce(v_cat, v_c.title), v_inv.amount, 'sub_invoice')
  returning id into v_cost;
  update public.sub_invoices
    set status = 'approved', cost_entry_id = v_cost, extra_change_order_id = v_co,
        retainage_held = case when v_ret then round(amount * coalesce(v_c.retainage_pct, 0) / 100, 2) else 0 end
    where id = p_invoice_id;
  update public.documents set cost_entry_id = v_cost where sub_invoice_id = p_invoice_id and doc_kind <> 'waiver';
  return v_cost;
end;
$$;
revoke execute on function public.approve_sub_invoice(uuid, text) from public, anon;
grant execute on function public.approve_sub_invoice(uuid, text) to authenticated;

-- Rejecting takes an approved invoice back out of job costs, and takes back the
-- extra work that was approved with it (or the sub could bill it a second time).
create or replace function public.reject_sub_invoice(p_invoice_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_co public.change_orders;
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status = 'paid' then
    raise exception 'This invoice was paid already.';
  end if;
  if v_inv.cost_entry_id is not null then
    delete from public.cost_entries where id = v_inv.cost_entry_id;
  end if;
  if v_inv.extra_change_order_id is not null then
    select * into v_co from public.change_orders where id = v_inv.extra_change_order_id for update;
    if v_co.status = 'approved' then
      update public.subcontracts set amount = amount - v_co.sub_change where id = v_co.subcontract_id;
      update public.budget_lines
         set budgeted_cost = budgeted_cost - v_co.cost_change, committed_cost = committed_cost - v_co.sub_change
       where id = v_co.budget_line_id;
      update public.change_orders set status = 'void' where id = v_co.id;
    end if;
  end if;
  update public.sub_invoices
    set status = 'rejected', reject_reason = nullif(trim(p_reason), ''), cost_entry_id = null, extra_change_order_id = null
    where id = p_invoice_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Asking before the invoice
-- ---------------------------------------------------------------------------
create function public.ask_sub_extra(p_subcontract_id uuid, p_amount numeric, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_id uuid;
begin
  -- Locked, so a double tap can't get past the check for the same request below.
  select * into v_c from public.subcontracts
   where id = p_subcontract_id and sub_id = public.my_sub_id() and sent_at is not null for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  if v_c.sign_required and v_c.signed_at is null then
    raise exception 'Please sign your contract first.';
  end if;
  if p_amount is null or round(p_amount, 2) <= 0 then
    raise exception 'Enter the price for the extra work.';
  end if;
  if nullif(trim(p_reason), '') is null then
    raise exception 'Say what the extra work is.';
  end if;
  if exists (select 1 from public.sub_extra_requests
              where subcontract_id = v_c.id and status = 'open' and amount = round(p_amount, 2)
                and lower(trim(reason)) = lower(trim(p_reason))) then
    raise exception 'You already asked for this one. It''s waiting for an answer.';
  end if;
  insert into public.sub_extra_requests (subcontract_id, sub_id, project_id, amount, reason)
  values (v_c.id, v_c.sub_id, v_c.project_id, round(p_amount, 2), trim(p_reason))
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.ask_sub_extra(uuid, numeric, text) from public, anon;
grant execute on function public.ask_sub_extra(uuid, numeric, text) to authenticated;

create function public.withdraw_sub_extra(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.sub_extra_requests set status = 'withdrawn', answered_at = now()
   where id = p_id and sub_id = public.my_sub_id() and status = 'open';
  if not found then
    raise exception 'That request was already answered.';
  end if;
end;
$$;
revoke execute on function public.withdraw_sub_extra(uuid) from public, anon;
grant execute on function public.withdraw_sub_extra(uuid) to authenticated;

create function public.answer_sub_extra(p_id uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_r public.sub_extra_requests;
  v_co uuid;
begin
  if not public.is_staff() then
    raise exception 'Request not found';
  end if;
  select * into v_r from public.sub_extra_requests where id = p_id for update;
  if not found then
    raise exception 'Request not found';
  end if;
  if v_r.status <> 'open' then
    raise exception 'This request was already %.', case v_r.status when 'withdrawn' then 'taken back by the sub' else v_r.status end;
  end if;
  if p_approve is null then
    raise exception 'Approve it or deny it.';
  end if;
  if p_approve then
    v_co := public.add_sub_extra(v_r.subcontract_id, v_r.amount, v_r.reason, 'The sub asked before billing');
  elsif nullif(trim(p_note), '') is null then
    raise exception 'Say why the extra isn''t approved. The sub sees it.';
  end if;
  update public.sub_extra_requests
     set status = case when p_approve then 'approved' else 'denied' end,
         answer_note = nullif(trim(p_note), ''), answered_at = now(), change_order_id = v_co
   where id = p_id;
end;
$$;
revoke execute on function public.answer_sub_extra(uuid, boolean, text) from public, anon;
grant execute on function public.answer_sub_extra(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The job's owner doesn't see changes that are only between us and a sub
-- ---------------------------------------------------------------------------
create or replace function public.client_change_orders()
returns table (id uuid, project_id uuid, number int, title text, description text, price_change numeric,
               days_change int, status public.co_status, sent_at timestamptz, approved_at timestamptz,
               approved_by_name text)
language sql stable security definer set search_path = public as $$
  select c.id, c.project_id, c.number, c.title, c.description, c.price_change, c.days_change, c.status,
         c.sent_at, c.approved_at, c.approved_by_name
  from public.change_orders c join public.projects p on p.id = c.project_id
  where p.client_id is not null and p.client_id = public.my_client_id() and c.status <> 'draft'
    and not (c.price_change = 0 and c.sub_change <> 0 and c.sent_at is null)
  order by c.number
$$;
