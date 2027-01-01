-- Fewer steps for subs and the office.
--   1. A sub reads and signs the conditional waiver while sending the invoice.
--      The unconditional one still comes after they're paid.
--   2. Who an invoice should be made out to (the property's owner and address),
--      and whether the PDF the sub sent says so.
--   3. A job moves along by itself: sending a bid package makes it Getting
--      bids, a signed contract is still planning, and the first started task
--      makes it Building.

-- ---------------------------------------------------------------------------
-- 1. Invoice and conditional waiver in one step
-- ---------------------------------------------------------------------------
-- The waiver for an invoice that hasn't been sent: the invoice is made, its
-- waiver is read, and it's all undone. So there is one set of rules and one
-- wording, and what the sub reads is exactly what sending would make.
create function public.preview_invoice_waiver(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text,
  p_due_date date default null, p_period_from date default null, p_period_to date default null,
  p_extra_amount numeric default 0, p_extra_reason text default null, p_final boolean default false
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_text text;
begin
  begin
    v_id := public.submit_sub_invoice(p_subcontract_id, p_invoice_no, p_invoice_date, p_amount, p_description,
                                      p_due_date, p_period_from, p_period_to, p_extra_amount, p_extra_reason);
    if p_final then
      perform public.set_invoice_final(v_id, true);
    end if;
    v_text := public.lien_waiver_text(v_id, 'conditional');
    raise exception using errcode = 'PW001', message = 'undo';
  exception when sqlstate 'PW001' then
    null; -- the invoice is gone again, the wording stays
  end;
  return v_text;
end;
$$;
revoke execute on function public.preview_invoice_waiver(uuid, text, date, numeric, text, date, date, date, numeric, text, boolean) from public, anon;
grant execute on function public.preview_invoice_waiver(uuid, text, date, numeric, text, date, date, date, numeric, text, boolean) to authenticated;

-- Both or neither: if the waiver can't be signed, no invoice is left behind.
-- p_seen: md5 of the wording on the sub's screen. It's required here.
create function public.send_signed_invoice(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text,
  p_due_date date, p_period_from date, p_period_to date, p_extra_amount numeric, p_extra_reason text, p_final boolean,
  p_name text, p_title text, p_kept text, p_owed jsonb, p_seen text, p_ip text, p_user_agent text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if nullif(trim(p_seen), '') is null then
    raise exception 'Read the lien waiver, then sign.';
  end if;
  v_id := public.submit_sub_invoice(p_subcontract_id, p_invoice_no, p_invoice_date, p_amount, p_description,
                                    p_due_date, p_period_from, p_period_to, p_extra_amount, p_extra_reason);
  if coalesce(p_final, false) then
    perform public.set_invoice_final(v_id, true);
  end if;
  perform public.sign_lien_waiver(v_id, 'conditional', p_name, p_title, false, p_kept, p_owed, p_seen, p_ip, p_user_agent);
  return v_id;
end;
$$;
revoke execute on function public.send_signed_invoice(uuid, text, date, numeric, text, date, date, date, numeric, text, boolean, text, text, text, jsonb, text, text, text) from public, anon;
grant execute on function public.send_signed_invoice(uuid, text, date, numeric, text, date, date, date, numeric, text, boolean, text, text, text, jsonb, text, text, text) to authenticated;

-- The waiver is signed by the sub's exact legal name, like the contract, now
-- that they give it at sign-up. The only change is the line that sets v_sub.name.
create or replace function public.lien_waiver_text(p_invoice_id uuid, p_kind text, p_kept text default null, p_owed text default null) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub public.subs;
  v_job public.projects;
  v_set public.company_settings;
  v_missing text[];
  v_payer text;
  v_through text;
  v_paid text;
  v_held numeric;
  v_pay numeric;
  v_before numeric;
  v_owed_bills numeric;
  v_contract numeric;
  v_retainage numeric;
  v_unpaid text;
  v_open text;
  v_ref text;
  v_title text;
  v_kept text := nullif(trim(regexp_replace(coalesce(p_kept, ''), '\s+', ' ', 'g')), '');
  v_owed text := nullif(trim(translate(regexp_replace(coalesce(p_owed, ''), '\s+', ' ', 'g'), '{}', '')), '');
  v_tpl text;
  v_property text;
  r record;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id;
  if not found or not (public.is_staff() or v_inv.sub_id = public.my_sub_id()) then
    raise exception 'Invoice not found';
  end if;
  if p_kind not in ('conditional', 'unconditional') then
    raise exception 'Pick conditional or unconditional.';
  end if;
  v_missing := public.waiver_job_missing(v_inv.project_id);
  if coalesce(array_length(v_missing, 1), 0) > 0 then
    raise exception 'This waiver isn''t ready yet. The office still has to add the % for this job.', array_to_string(v_missing, ' and the ');
  end if;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select * into v_sub from public.subs where id = v_inv.sub_id;
  v_sub.name := coalesce(nullif(trim(v_sub.legal_name), ''), v_sub.name);
  select * into v_job from public.projects where id = v_inv.project_id;
  select * into v_set from public.company_settings limit 1;
  -- The company that pays on this job. The job's own setting comes with a later
  -- migration (projects.signing_company), so it's read by name, there or not.
  v_payer := coalesce(nullif(trim(to_jsonb(v_job) ->> 'signing_company'), ''), nullif(trim(v_set.name), ''), 'the company paying us');
  v_property := concat_ws('. Legal description: ', nullif(trim(v_job.address), ''), nullif(trim(v_job.legal_description), ''));
  if nullif(trim(v_job.address), '') is null then
    v_property := 'Legal description: ' || trim(v_job.legal_description);
  end if;
  v_through := to_char(public.waiver_through(v_inv, p_kind), 'FMMonth FMDD, YYYY');
  v_held := public.sub_invoice_held(v_inv);
  v_pay := v_inv.amount - v_held;

  -- The rest of the contract: what was paid, what's still out, what's held.
  select coalesce(sum(o.amount - public.sub_invoice_held(o)) filter (where o.status = 'paid'), 0),
         coalesce(sum(public.sub_invoice_held(o)), 0) + v_held - coalesce(sum(o.amount) filter (where o.is_retainage_release and o.status = 'paid'), 0)
           - case when v_inv.is_retainage_release then v_inv.amount else 0 end,
         string_agg(coalesce('#' || nullif(trim(o.invoice_no), ''), 'dated ' || to_char(o.invoice_date, 'FMMon FMDD, YYYY')) || ' '
             || public.money_text(o.amount - public.sub_invoice_held(o)), ', ' order by o.invoice_date, o.created_at)
           filter (where o.status in ('submitted', 'approved') and not o.is_retainage_release),
         coalesce(sum(o.amount - public.sub_invoice_held(o)) filter (where o.status in ('submitted', 'approved') and not o.is_retainage_release), 0)
    into v_before, v_retainage, v_unpaid, v_owed_bills
    from public.sub_invoices o
   where o.subcontract_id = v_inv.subcontract_id and o.id <> v_inv.id and o.status <> 'rejected';
  v_retainage := greatest(v_retainage, 0);
  v_contract := v_c.amount + case when v_inv.status = 'submitted' then v_inv.extra_amount else 0 end;

  v_open := concat_ws('; ', public.waiver_open_items(v_inv.id), v_kept);
  if v_inv.is_final then
    v_open := concat_ws('; ', case when v_retainage > 0 then 'retainage still held ' || public.money_text(v_retainage) end,
                        case when v_unpaid is not null then 'other invoices not paid yet ' || v_unpaid end, nullif(v_open, ''));
  end if;

  v_ref := nullif(trim(v_inv.paid_ref), '');
  v_paid := case when v_inv.paid_method = 'ach' or v_ref ~* '^ach\M' then 'direct deposit'
                 when v_ref is null then 'check'
                 when v_ref ~* '^(check|chk|ck|wire|#)' then v_ref
                 else 'check #' || v_ref end;
  v_title := upper(p_kind) || case when v_inv.is_final then ' WAIVER, FINAL PAYMENT' else ' WAIVER, PROGRESS PAYMENT' end;
  v_tpl := case when v_inv.is_final and p_kind = 'conditional' then v_set.waiver_final_conditional_text
                when v_inv.is_final then v_set.waiver_final_unconditional_text
                when p_kind = 'conditional' then v_set.waiver_conditional_text
                else v_set.waiver_unconditional_text end;
  -- What the sub typed goes in last, so a blank typed by a sub is never filled in.
  for r in select * from (values
      ('{payment}', public.money_text(v_pay)), ('{amount}', public.money_text(v_pay)),
      ('{through}', v_through), ('{paid_by}', v_paid), ('{check}', v_paid),
      ('{paid_date}', coalesce(to_char(v_inv.paid_date, 'FMMonth FMDD, YYYY'), 'date not entered')),
      ('{retainage}', case when v_retainage > 0 then public.money_text(v_retainage) else 'none' end),
      ('{unpaid_invoices}', coalesce(v_unpaid, 'none')),
      ('{final_contract}', public.money_text(v_contract)), ('{paid_to_date}', public.money_text(v_before)),
      ('{total_paid}', public.money_text(v_before + v_pay)), ('{left_over}', public.money_text(v_owed_bills + v_retainage)),
      ('{supplier_min}', public.money_text(v_set.supplier_waiver_min)),
      ('{payer}', v_payer), ('{owner}', trim(v_job.property_owner)), ('{job}', v_job.name), ('{claimant}', v_sub.name),
      ('{owed_list}', coalesce(v_owed, 'none')), ('{open_items}', coalesce(nullif(v_open, ''), 'none'))
    ) as x(k, v)
  loop
    v_tpl := replace(v_tpl, r.k, r.v);
  end loop;
  return v_title || E'\n\n'
    || 'Signed by: ' || v_sub.name || E'\n'
    || 'Paid by: ' || v_payer || E'\n'
    || 'Property owner: ' || trim(v_job.property_owner) || E'\n'
    || case when nullif(trim(v_job.lender), '') is not null then 'Construction lender: ' || trim(v_job.lender) || E'\n' else '' end
    || 'Job: ' || v_job.name || E'\n'
    || 'Property: ' || v_property || E'\n'
    || 'Contract: ' || v_c.title || E'\n'
    -- Where this bill sits in the contract. The final waivers say it in their first part.
    || case when v_inv.is_final then '' else
         'Contract amount, with change orders: ' || public.money_text(v_contract) || E'\n'
         || 'Paid on it so far, not counting this payment: ' || public.money_text(v_before) || E'\n' end
    || case when v_inv.is_retainage_release then 'Invoice: retainage release dated ' else 'Invoice: ' || coalesce('#' || nullif(trim(v_inv.invoice_no), ''), '(no number)') || ' dated ' end
      || to_char(v_inv.invoice_date, 'FMMonth FMDD, YYYY') || E'\n'
    || 'This payment: ' || public.money_text(v_pay)
      || case when v_held > 0 then ' (invoice ' || public.money_text(v_inv.amount) || ' less ' || public.money_text(v_held) || ' retainage)' else '' end || E'\n'
    || 'Work through: ' || v_through
    || E'\n\n' || v_tpl;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Who the invoice is made out to
-- ---------------------------------------------------------------------------
-- The sub's own jobs with a contract. waiver_ready = the office has filled in what a waiver needs.
create function public.sub_invoice_to()
returns table (project_id uuid, property_owner text, address text, waiver_ready boolean)
language sql stable security definer set search_path = public as $$
  select p.id, nullif(trim(p.property_owner), ''), coalesce(nullif(trim(p.address), ''), nullif(trim(p.legal_description), '')),
         coalesce(array_length(public.waiver_job_missing(p.id), 1), 0) = 0
    from public.projects p
   where public.my_sub_id() is not null
     and exists (select 1 from public.subcontracts c where c.project_id = p.id and c.sub_id = public.my_sub_id() and c.sent_at is not null)
$$;
revoke execute on function public.sub_invoice_to() from public, anon;
grant execute on function public.sub_invoice_to() to authenticated;

-- What the PDF doesn't show: '{}' = it has both, null = nobody could tell (a photo or a scan).
alter table public.sub_invoices add column made_out_missing text[];

create function public.note_invoice_made_out(p_invoice_id uuid, p_missing text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from unnest(p_missing) m where m not in ('owner', 'address')) then
    raise exception 'Pick owner or address.';
  end if;
  update public.sub_invoices set made_out_missing = p_missing
   where id = p_invoice_id and status = 'submitted' and made_out_missing is null
     and (public.is_staff() or sub_id = public.my_sub_id());
end;
$$;
revoke execute on function public.note_invoice_made_out(uuid, text[]) from public, anon;
grant execute on function public.note_invoice_made_out(uuid, text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The job's status follows the work
-- ---------------------------------------------------------------------------
-- Only ever forward, and only from the steps before it: a job someone set to
-- Punch list, Done or Dropped stays there.
create function public.job_bidding() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'bidding' and (tg_op = 'INSERT' or old.status <> 'bidding') then
    update public.projects set status = 'bidding' where id = new.project_id and status = 'lead';
  end if;
  return null;
end;
$$;
create trigger scopes_job_bidding after insert or update of status on public.scopes
  for each row execute function public.job_bidding();

create function public.job_signed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.signed_at is not null and (tg_op = 'INSERT' or old.signed_at is null) then
    update public.projects set status = 'signed' where id = new.project_id and status in ('lead', 'bidding');
  end if;
  return null;
end;
$$;
create trigger subcontracts_job_signed after insert or update of signed_at on public.subcontracts
  for each row execute function public.job_signed();

create function public.job_started() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'not_started' and (tg_op = 'INSERT' or old.status = 'not_started') then
    update public.projects set status = 'active' where id = new.project_id and status in ('lead', 'bidding', 'signed');
  end if;
  return null;
end;
$$;
-- Not "update of status": the percent trigger can change the status on its own.
create trigger schedule_tasks_job_started after insert or update on public.schedule_tasks
  for each row execute function public.job_started();
