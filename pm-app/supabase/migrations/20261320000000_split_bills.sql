-- One sub bill for several trades. `split` holds its parts:
--   [{account, category, amount, held, cost_entry_id}]
-- account = the QuickBooks account, category = the job cost category, held = its
-- share of the retainage. Empty = the whole bill is the contract's own trade.
alter table public.sub_invoices
  add column split jsonb,
  -- Which part the extra work on the bill is in.
  add column extra_account text,
  -- Where the split came from and what to check: {from, check: [...]}. Cleared when the office saves its own split.
  add column split_note jsonb;
-- A contract that covers several trades (framing, siding and roofing): each
-- trade's price, set once by the office. [{account, category, amount}]. It isn't
-- contract wording, so it can be set after signing.
alter table public.subcontracts add column trade_prices jsonb;

create function public.set_contract_trade_prices(p_subcontract_id uuid, p_prices jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_prices jsonb;
begin
  if not public.is_staff() then
    raise exception 'Contract not found';
  end if;
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  if jsonb_array_length(coalesce(p_prices, '[]')) > 0 then
    select jsonb_agg(jsonb_build_object('account', p->>'account', 'category', p->>'category', 'amount', round((p->>'amount')::numeric, 2)) order by n)
      into v_prices from jsonb_array_elements(p_prices) with ordinality as t(p, n);
    if jsonb_array_length(v_prices) < 2
       or (select count(distinct p->>'account') from jsonb_array_elements(v_prices) p) <> jsonb_array_length(v_prices)
       or exists (select 1 from jsonb_array_elements(v_prices) p where p->>'category' is null or coalesce((p->>'amount')::numeric, 0) <= 0) then
      raise exception 'Give at least two different trades, each with a price.';
    end if;
    if (select sum((p->>'amount')::numeric) from jsonb_array_elements(v_prices) p) <> v_c.amount then
      raise exception 'The trades have to add up to the contract, %.', to_char(v_c.amount, 'FM$999,999,990.00');
    end if;
  end if;
  update public.subcontracts set trade_prices = v_prices where id = p_subcontract_id;
end;
$$;
revoke execute on function public.set_contract_trade_prices(uuid, jsonb) from public, anon;
grant execute on function public.set_contract_trade_prices(uuid, jsonb) to authenticated;

-- Adds to (or takes from) one part of a split or price list. A part at zero drops off.
create function public.add_to_part(p_parts jsonb, p_account text, p_amount numeric) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_agg(q order by n) from (
    select case when p->>'account' = p_account then p || jsonb_build_object('amount', (p->>'amount')::numeric + p_amount) else p end as q, n
      from jsonb_array_elements(p_parts) with ordinality as t(p, n)) x
   where (q->>'amount')::numeric > 0
$$;

-- Right after a bill is sent, the app reads its PDF and fills in the split, so the
-- sub types nothing. Only once, and only on a new bill: from then on it's the
-- office's. `p_note` says where the split came from and what to check.
create function public.suggest_invoice_split(p_invoice_id uuid, p_split jsonb, p_note jsonb, p_extra_account text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found or (v_inv.sub_id is distinct from public.my_sub_id() and not public.is_staff()) then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status <> 'submitted' or v_inv.split is not null or v_inv.split_note is not null then
    raise exception 'This bill was already split.';
  end if;
  if length(p_note::text) > 5000 or length(p_split::text) > 5000 then
    raise exception 'That split is too long.';
  end if;
  if p_split is not null then
    if exists (select 1 from jsonb_array_elements(p_split) p
                where nullif(trim(p->>'account'), '') is null or nullif(trim(p->>'category'), '') is null
                   or coalesce((p->>'amount')::numeric, 0) <= 0 or (p->>'amount')::numeric <> round((p->>'amount')::numeric, 2))
       or (select sum((p->>'amount')::numeric) from jsonb_array_elements(p_split) p) is distinct from v_inv.amount then
      raise exception 'The parts don''t add up to the bill.';
    end if;
    -- Only what a split holds: nothing else can ride along.
    select jsonb_agg(jsonb_build_object('account', trim(p->>'account'), 'category', trim(p->>'category'), 'amount', (p->>'amount')::numeric) order by n)
      into p_split from jsonb_array_elements(p_split) with ordinality as t(p, n);
  end if;
  update public.sub_invoices
     set split = p_split, split_note = p_note,
         extra_account = case when extra_amount > 0 and exists (
           select 1 from jsonb_array_elements(p_split) p where p->>'account' = p_extra_account and (p->>'amount')::numeric >= extra_amount) then p_extra_account end
   where id = p_invoice_id;
end;
$$;
revoke execute on function public.suggest_invoice_split(uuid, jsonb, jsonb, text) from public, anon;
grant execute on function public.suggest_invoice_split(uuid, jsonb, jsonb, text) to authenticated;

-- Puts an approved bill in the job's costs: one row, or one per part of its split.
-- Safe to run again after the split changes; it replaces the rows it made before.
create function public.record_sub_invoice_cost(p_invoice_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub text;
  v_cat text;
  v_cost uuid;
  v_first uuid;
  v_part record;
  v_split jsonb := '[]';
  v_before numeric := 0;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select name into v_sub from public.subs where id = v_inv.sub_id;
  select coalesce(category, name) into v_cat from public.budget_lines where id = v_c.budget_line_id;

  delete from public.cost_entries
   where id = v_inv.cost_entry_id
      or id in (select (p->>'cost_entry_id')::uuid from jsonb_array_elements(coalesce(v_inv.split, '[]')) p);

  for v_part in
    select p->>'account' as account, p->>'category' as category, (p->>'amount')::numeric as amount
      from jsonb_array_elements(coalesce(v_inv.split, jsonb_build_array(jsonb_build_object('amount', v_inv.amount)))) with ordinality as t(p, n)
     order by n
  loop
    -- The budget line stays the contract's: that's where its money was planned.
    insert into public.cost_entries (project_id, budget_line_id, entry_date, vendor, invoice_no, description, category, amount, source)
    values (v_inv.project_id, v_c.budget_line_id, v_inv.invoice_date, v_sub, v_inv.invoice_no,
            coalesce(v_inv.description, v_c.title), coalesce(v_part.category, v_cat, v_c.title), v_part.amount, 'sub_invoice')
    returning id into v_cost;
    v_first := coalesce(v_first, v_cost);
    -- Rounding on the running total, so the parts add up to exactly what's held.
    v_split := v_split || jsonb_build_object(
      'account', v_part.account, 'category', v_part.category, 'amount', v_part.amount, 'cost_entry_id', v_cost,
      'held', coalesce(round(v_inv.retainage_held * (v_before + v_part.amount) / nullif(v_inv.amount, 0), 2) - round(v_inv.retainage_held * v_before / nullif(v_inv.amount, 0), 2), 0));
    v_before := v_before + v_part.amount;
  end loop;

  update public.sub_invoices
     set cost_entry_id = v_first, split = case when v_inv.split is null then null else v_split end
   where id = p_invoice_id;
  update public.documents set cost_entry_id = v_first where sub_invoice_id = p_invoice_id and doc_kind <> 'waiver';
  return v_first;
end;
$$;
revoke execute on function public.record_sub_invoice_cost(uuid) from public, anon, authenticated;

-- Staff split a bill by trade, before or after approving it, until it's in QuickBooks.
create function public.set_sub_invoice_split(p_invoice_id uuid, p_split jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_sum numeric;
  v_split jsonb;
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status not in ('submitted', 'approved') then
    raise exception 'Only a bill that isn''t paid yet can be split.';
  end if;
  if v_inv.is_retainage_release then
    raise exception 'A retainage release follows the bills it was held from.';
  end if;
  if exists (select 1 from public.qbo_links where entity = 'sub_invoice' and local_id = p_invoice_id::text and qbo_id is not null) then
    raise exception 'This bill is already in QuickBooks, so its split can''t change here.';
  end if;
  if v_inv.status = 'approved' and exists (select 1 from public.sub_invoices where subcontract_id = v_inv.subcontract_id
                                              and is_retainage_release and status <> 'rejected') then
    raise exception 'Retainage on this contract was already released, so this bill''s split can''t change.';
  end if;

  if jsonb_array_length(coalesce(p_split, '[]')) > 0 then
    select sum(amount), jsonb_agg(jsonb_build_object('account', account, 'category', category, 'amount', amount) order by n)
      into v_sum, v_split
      from (select nullif(trim(p->>'account'), '') as account, nullif(trim(p->>'category'), '') as category,
                   round((p->>'amount')::numeric, 2) as amount, n
              from jsonb_array_elements(p_split) with ordinality as t(p, n)) x;
    if exists (select 1 from jsonb_array_elements(v_split) p
                where p->>'account' is null or p->>'category' is null or coalesce((p->>'amount')::numeric, 0) <= 0) then
      raise exception 'Every part of the split needs a trade and an amount.';
    end if;
    -- With extra work waiting for a yes, the split can also be for the bill without it.
    if v_sum <> v_inv.amount and not (v_inv.status = 'submitted' and v_inv.extra_amount > 0 and v_sum = v_inv.amount - v_inv.extra_amount) then
      raise exception 'The parts add up to %, but the bill is %.', to_char(v_sum, 'FM$999,999,990.00'), to_char(v_inv.amount, 'FM$999,999,990.00');
    end if;
  end if;

  if v_inv.status = 'approved' then
    -- Take out the old parts' costs first: the new split doesn't know them.
    delete from public.cost_entries
     where id = v_inv.cost_entry_id
        or id in (select (p->>'cost_entry_id')::uuid from jsonb_array_elements(coalesce(v_inv.split, '[]')) p);
  end if;
  update public.sub_invoices set split = v_split, split_note = null where id = p_invoice_id;
  if v_inv.status = 'approved' then
    perform public.record_sub_invoice_cost(p_invoice_id);
  end if;
end;
$$;
revoke execute on function public.set_sub_invoice_split(uuid, jsonb) from public, anon;
grant execute on function public.set_sub_invoice_split(uuid, jsonb) to authenticated;

-- Same as before, except the job cost comes from record_sub_invoice_cost().
create or replace function public.approve_sub_invoice(p_invoice_id uuid, p_deny_extra_reason text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub text;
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
           -- The extra comes off its own trade, unless the office already split the bill without it.
           split = case when extra_account is not null
                         and (select sum((p->>'amount')::numeric) from jsonb_array_elements(split) p) = amount
                         and exists (select 1 from jsonb_array_elements(split) p where p->>'account' = extra_account and (p->>'amount')::numeric >= extra_amount)
                        then public.add_to_part(split, extra_account, -extra_amount) else split end,
           extra_denied_amount = extra_amount, extra_denied_reason = trim(p_deny_extra_reason)
     where id = p_invoice_id
     returning * into v_inv;
  elsif v_inv.extra_amount > 0 then
    v_co := public.add_sub_extra(v_c.id, v_inv.extra_amount, v_inv.extra_reason,
      'Billed on invoice ' || coalesce('#' || v_inv.invoice_no, 'dated ' || to_char(v_inv.invoice_date, 'FMMon FMDD, YYYY')));
    update public.subcontracts set trade_prices = public.add_to_part(trade_prices, v_inv.extra_account, v_inv.extra_amount)
     where id = v_c.id and trade_prices is not null and v_inv.extra_account is not null;
  end if;

  if v_inv.split is not null and (select sum((p->>'amount')::numeric) from jsonb_array_elements(v_inv.split) p) <> v_inv.amount then
    raise exception 'This bill''s split by trade doesn''t add up to the % you''re approving. Fix the split first.', to_char(v_inv.amount, 'FM$999,999,990.00');
  end if;
  update public.sub_invoices
    set status = 'approved', extra_change_order_id = v_co,
        retainage_held = case when v_ret then round(amount * coalesce(v_c.retainage_pct, 0) / 100, 2) else 0 end
    where id = p_invoice_id;
  return public.record_sub_invoice_cost(p_invoice_id);
end;
$$;

-- Same as before, except it takes back every part of a split bill.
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
  delete from public.cost_entries
   where id = v_inv.cost_entry_id
      or id in (select (p->>'cost_entry_id')::uuid from jsonb_array_elements(coalesce(v_inv.split, '[]')) p);
  if v_inv.extra_change_order_id is not null then
    select * into v_co from public.change_orders where id = v_inv.extra_change_order_id for update;
    if v_co.status = 'approved' then
      update public.subcontracts
         set amount = amount - v_co.sub_change,
             trade_prices = case when trade_prices is null or v_inv.extra_account is null then trade_prices
                                 else public.add_to_part(trade_prices, v_inv.extra_account, -v_co.sub_change) end
       where id = v_co.subcontract_id;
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

-- Same as before, plus the split.
create or replace function public.release_retainage(p_subcontract_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_held numeric;
  v_released numeric;
  v_id uuid;
  v_split jsonb;
begin
  if not public.is_staff() then
    raise exception 'Contract not found';
  end if;
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  select coalesce(sum(retainage_held), 0) into v_held from public.sub_invoices
    where subcontract_id = v_c.id and status in ('approved', 'paid') and not is_retainage_release;
  select coalesce(sum(amount), 0) into v_released from public.sub_invoices
    where subcontract_id = v_c.id and status <> 'rejected' and is_retainage_release;
  if v_held - v_released <= 0 then
    raise exception 'Nothing is held on this contract.';
  end if;
  insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, description,
                                   status, is_retainage_release, waiver_status)
  values (v_c.id, v_c.sub_id, v_c.project_id, null, current_date, v_held - v_released, 'Retainage release',
          'approved', true, 'none')
  returning id into v_id;

  -- What was held from each trade goes back to that trade.
  select jsonb_agg(jsonb_build_object('account', account, 'category', category, 'amount', held) order by account nulls last)
    into v_split
    from (
      select account, category, sum(held) as held
        from (
          select p->>'account' as account, p->>'category' as category,
                 case when i.is_retainage_release then -(p->>'amount')::numeric else (p->>'held')::numeric end as held
            from public.sub_invoices i
           cross join lateral jsonb_array_elements(coalesce(i.split,
                   jsonb_build_array(jsonb_build_object('amount', i.amount, 'held', i.retainage_held)))) p
           where i.subcontract_id = v_c.id and i.id <> v_id
             and (i.status in ('approved', 'paid') or (i.is_retainage_release and i.status <> 'rejected'))
        ) x group by account, category having sum(held) <> 0
    ) y;
  if exists (select 1 from jsonb_array_elements(v_split) p where p->>'account' is not null) then
    update public.sub_invoices set split = v_split where id = v_id;
  end if;
  return v_id;
end;
$$;
