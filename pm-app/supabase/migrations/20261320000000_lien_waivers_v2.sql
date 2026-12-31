-- Lien waivers, round 2.
--   1. Four waivers: conditional and unconditional, for a progress payment and
--      for the final one. The final conditional is needed before the last
--      payment or a retainage release.
--   2. The amount is the money actually paid (the bill less retainage), and the
--      waiver lists what the sub keeps: retainage, unpaid bills, open extra work.
--   3. A payment that bounces: the bill goes back to unpaid and its
--      unconditional waiver is void.
--   4. A signed waiver is never deleted or changed, only marked void.
--   5. Paper waivers are records too, always with a file.
--   6. Waivers from a sub's own suppliers and subs.
--   7. The property owner and an address or legal description come first.
-- Alaska: AS 34.35.117 (a waiver can't cover work after it's signed, and can't
-- waive a worker's own lien) and AS 34.35.062 (stop-lending notice).
-- The wording is a DRAFT until an attorney approves it. It lives in Settings,
-- so it can be swapped without touching code.

-- ---------------------------------------------------------------------------
-- Settings, jobs, invoices
-- ---------------------------------------------------------------------------
alter table public.projects add column legal_description text;

alter table public.company_settings
  -- A sub's supplier or sub owed this much or more signs a waiver too.
  add column supplier_waiver_min numeric(12,2) not null default 5000 check (supplier_waiver_min >= 0),
  add column waiver_final_conditional_text text not null default
'1. The final numbers. Contract with all change orders: {final_contract}. Already paid: {paid_to_date}. This last payment, with all retainage: {payment}. Billed and still owed after this payment: {left_over}.

2. What we give up. Our work under the contract above is finished. Once we receive {payment} and it clears, we give up all lien rights, our right to send a stop-lending notice, and all claims for payment under that contract, including extra work. This protects the property, its owner, {payer} and the construction lender. The only things we keep are listed here: {open_items}.

3. When it starts. We give up nothing until we have the money. A check must clear our bank. A direct deposit must arrive. If the payment is stopped, returned or reversed, this waiver has no effect until the payment is replaced and clears.

4. Our workers, subs and suppliers. They have been paid in full, or will be within 7 days after this payment clears. Anyone we owe {supplier_min} or more is listed here: {owed_list}. This waiver does not give up any worker''s own lien rights.

5. What stays in place. Our warranty, and our promises in the contract about insurance and claims by others, continue.

6. Signature. I am allowed to sign for {claimant}. I agree to sign electronically, and my typed name is my signature.',
  add column waiver_final_unconditional_text text not null default
'STOP. Sign this only after the last payment is in your bank and has cleared. Once you sign, you give up these rights.

1. We have been paid in full. We received the last payment of {payment} by {paid_by} on {paid_date}, and it has cleared. Contract with all change orders: {final_contract}. Total paid: {total_paid}.

2. What we give up. Our work under the contract above is finished. We give up all lien rights, our right to send a stop-lending notice, and all claims for payment under that contract, including extra work. This protects the property, its owner, {payer} and the construction lender. The only things we keep are listed here: {open_items}.

3. Our workers, subs and suppliers. They have been paid in full, or will be within 7 days after this payment cleared. Anyone we owe {supplier_min} or more is listed here: {owed_list}. This waiver does not give up any worker''s own lien rights.

4. What stays in place. Our warranty, and our promises in the contract about insurance and claims by others, continue.

5. Signature. I am allowed to sign for {claimant}. I agree to sign electronically, and my typed name is my signature.',
  alter column waiver_conditional_text set default
'1. What we give up. Once we receive {payment} and it clears, we give up our lien rights, our right to send a stop-lending notice, and our claims for payment, for all labor, services, equipment and materials we furnished to this job under the contract above, including extra work, through {through}. This does not include anything listed in part 3. It protects the property, its owner, {payer} and the construction lender.

2. When it starts. We give up nothing until we have the money. A check must clear our bank. A direct deposit must arrive. If the payment is stopped, returned or reversed, this waiver has no effect until the payment is replaced and clears.

3. What we keep. We keep our rights to these amounts only:
- Retainage held so far: {retainage}
- Other invoices not paid yet: {unpaid_invoices}
- Extra work or claims not settled yet: {open_items}
If it is not listed here, we give it up when this payment clears. Work we do after {through} is not covered.

4. Our workers, subs and suppliers. They have been paid from our earlier payments for this job. We will pay what we owe them from this payment within 7 days after it clears. Anyone we owe {supplier_min} or more on this job is listed here: {owed_list}. This waiver does not give up any worker''s own lien rights.

5. Signature. I am allowed to sign for {claimant}. I agree to sign electronically, and my typed name is my signature.',
  alter column waiver_unconditional_text set default
'STOP. Sign this only after the money is in your bank and has cleared. Once you sign, you give up these rights.

1. We have been paid. We received {payment} by {paid_by} on {paid_date}, and it has cleared.

2. What we give up. We give up our lien rights, our right to send a stop-lending notice, and our claims for payment, for all labor, services, equipment and materials we furnished to this job under the contract above, including extra work, through {through}. This does not include anything listed in part 3. It protects the property, its owner, {payer} and the construction lender.

3. What we keep. We keep our rights to these amounts only:
- Retainage held so far: {retainage}
- Other invoices not paid yet: {unpaid_invoices}
- Extra work or claims not settled yet: {open_items}
If it is not listed here, we have given it up. Work we do after {through} is not covered.

4. Our workers, subs and suppliers. We have paid them for this work, or will within 7 days after this payment cleared. Anyone we owe {supplier_min} or more on this job is listed here: {owed_list}. This waiver does not give up any worker''s own lien rights.

5. Signature. I am allowed to sign for {claimant}. I agree to sign electronically, and my typed name is my signature.';

-- Only wording nobody has edited moves to the new draft (md5 of the first defaults).
update public.company_settings set waiver_conditional_text = default where md5(waiver_conditional_text) = 'e0ebdb9be4f69a9dfcdaea3d610cac12';
update public.company_settings set waiver_unconditional_text = default where md5(waiver_unconditional_text) = 'db627e64b35f2bd73bddf4637fcb1226';

alter table public.sub_invoices
  -- The last payment on this contract, so its waivers are the final ones.
  add column is_final boolean not null default false,
  add column payment_returned_at timestamptz,
  add column payment_returned_note text,
  add column payment_returns int not null default 0;
update public.sub_invoices set is_final = true where is_retainage_release;

-- ---------------------------------------------------------------------------
-- Waiver records
-- ---------------------------------------------------------------------------
alter table public.lien_waivers
  add column final boolean not null default false,
  add column retainage_held numeric(12,2) not null default 0,
  -- What the sub kept, in words ("None" = nothing). Shown to the office.
  add column kept text,
  -- The part of that the sub typed, to fill in the next waiver on the bill.
  add column listed text,
  add column document_id uuid references public.documents(id) on delete set null,
  add column signed_email text,
  add column signed_ip text,
  add column signed_user_agent text,
  add column voided_at timestamptz,
  add column void_reason text,
  alter column signed_name drop not null,
  add constraint lien_waivers_how check (signed_how in ('portal', 'paper')),
  add constraint lien_waivers_signed check (signed_how = 'paper' or signed_name is not null),
  drop constraint lien_waivers_sub_invoice_id_kind_key;
-- One good waiver of each kind per bill. Void ones stay beside it.
create unique index lien_waivers_live on public.lien_waivers (sub_invoice_id, kind) where voided_at is null;

alter table public.documents drop constraint documents_doc_kind_check;
alter table public.documents add constraint documents_doc_kind_check
  check (doc_kind in ('file', 'invoice', 'waiver', 'supplier_waiver', 'insurance', 'w9', 'photo', 'bid_doc', 'bid', 'greeting_audio', 'greeting_voice', 'greeting_night', 'workers_comp'));

-- Paper waivers from before this were only a file and a status. Newest file wins.
insert into public.lien_waivers (sub_invoice_id, sub_id, project_id, kind, amount, through_date, body, signed_at, signed_how, document_id)
select distinct on (i.id) i.id, i.sub_id, i.project_id, case when i.waiver_status = 'unconditional' then 'unconditional' else 'conditional' end,
       i.amount - i.retainage_held, least(coalesce(i.period_to, i.invoice_date), d.created_at::date), 'Signed on paper. See the file.', d.created_at, 'paper', d.id
  from public.documents d join public.sub_invoices i on i.id = d.sub_invoice_id
 where d.doc_kind = 'waiver' and i.status <> 'rejected'
   and not exists (select 1 from public.lien_waivers w where w.sub_invoice_id = i.id)
 order by i.id, d.created_at desc;
update public.sub_invoices i set waiver_status = 'conditional'
 where waiver_status = 'none' and exists (select 1 from public.lien_waivers w where w.sub_invoice_id = i.id);

-- A signed waiver can only be marked void, once. Nothing else about it changes.
create function public.lien_waivers_keep() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    -- The owner's own test sub is the one exception, so test jobs can be cleaned up.
    if exists (select 1 from public.test_logins where kind = 'sub' and record_id = old.sub_id) then
      return old;
    end if;
    raise exception 'This has signed lien waivers, and those are kept for good, so it can''t be deleted. Mark the job Done instead.';
  end if;
  if old.voided_at is not null
     or (to_jsonb(new) - array['voided_at', 'void_reason', 'document_id']) is distinct from (to_jsonb(old) - array['voided_at', 'void_reason', 'document_id'])
     or (new.document_id is distinct from old.document_id and new.document_id is not null) then
    raise exception 'A signed lien waiver can''t be changed.';
  end if;
  return new;
end;
$$;
create trigger lien_waivers_keep before update or delete on public.lien_waivers
  for each row execute function public.lien_waivers_keep();

-- ---------------------------------------------------------------------------
-- A sub's own suppliers and subs
-- ---------------------------------------------------------------------------
create table public.supplier_waivers (
  id uuid primary key default gen_random_uuid(),
  sub_invoice_id uuid not null references public.sub_invoices(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  amount numeric(12,2) not null default 0 check (amount >= 0),
  added_by_office boolean not null default false,
  document_id uuid references public.documents(id) on delete set null,
  received_at timestamptz,
  not_needed_at timestamptz,
  created_at timestamptz not null default now()
);
create index supplier_waivers_invoice_idx on public.supplier_waivers (sub_invoice_id);
alter table public.supplier_waivers enable row level security;
-- Read-only through the API: the functions below do every write.
create policy supplier_waivers_staff on public.supplier_waivers for select to authenticated using (public.is_staff());
create policy supplier_waivers_sub on public.supplier_waivers for select to authenticated using (sub_id = public.my_sub_id());
revoke all on public.supplier_waivers from anon;
revoke insert, update, delete on public.supplier_waivers from authenticated;
grant select on public.supplier_waivers to authenticated;

-- The file behind a signed waiver is part of the record, so it stays too.
create function public.waiver_files_keep() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.lien_waivers w where w.document_id = old.id
              and not exists (select 1 from public.test_logins t where t.kind = 'sub' and t.record_id = w.sub_id))
     or exists (select 1 from public.supplier_waivers w where w.document_id = old.id
              and not exists (select 1 from public.test_logins t where t.kind = 'sub' and t.record_id = w.sub_id)) then
    raise exception 'This file is a signed lien waiver, and those are kept for good, so it can''t be deleted.';
  end if;
  return old;
end;
$$;
create trigger waiver_files_keep before delete on public.documents
  for each row execute function public.waiver_files_keep();

-- ---------------------------------------------------------------------------
-- Money on a waiver
-- ---------------------------------------------------------------------------
create function public.money_text(p numeric) returns text
language sql immutable set search_path = public as $$ select to_char(coalesce(p, 0), 'FM$999,999,990.00') $$;

-- What's held back from a bill. Before approval it's worked out the same way approval will.
create function public.sub_invoice_held(p public.sub_invoices) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when p.is_retainage_release then 0
    when p.status <> 'submitted' then p.retainage_held
    when coalesce((select retainage_enabled from public.company_settings limit 1), false)
      then round(p.amount * coalesce((select retainage_pct from public.subcontracts where id = p.subcontract_id), 0) / 100, 2)
    else 0 end
$$;
revoke execute on function public.sub_invoice_held(public.sub_invoices) from public, anon, authenticated;

create function public.waiver_status_now(p_invoice_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select kind from public.lien_waivers where sub_invoice_id = p_invoice_id and voided_at is null order by kind desc limit 1), 'none')
$$;
revoke execute on function public.waiver_status_now(uuid) from public, anon, authenticated;

-- The bill that uses up a contract is the last one, unless retainage is still to come.
create function public.sub_invoice_final_default() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_billed numeric;
begin
  if new.is_retainage_release then
    new.is_final := true;
  elsif not new.is_final then
    select * into v_c from public.subcontracts where id = new.subcontract_id;
    if not (coalesce((select retainage_enabled from public.company_settings limit 1), false) and coalesce(v_c.retainage_pct, 0) > 0)
       and not exists (select 1 from public.sub_invoices where subcontract_id = v_c.id and status <> 'rejected' and retainage_held > 0) then
      select coalesce(sum(amount - case when status = 'submitted' then extra_amount else 0 end), 0) into v_billed
        from public.sub_invoices where subcontract_id = v_c.id and status <> 'rejected' and not is_retainage_release;
      new.is_final := v_billed + new.amount - new.extra_amount >= v_c.amount;
    end if;
  end if;
  return new;
end;
$$;
create trigger sub_invoices_final_default before insert on public.sub_invoices
  for each row execute function public.sub_invoice_final_default();

-- The sub says "this is my last bill"; the office can say yes or no.
create function public.set_invoice_final(p_invoice_id uuid, p_final boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found or not (public.is_staff() or (v_inv.sub_id = public.my_sub_id() and p_final)) then
    raise exception 'Invoice not found';
  end if;
  if v_inv.is_final = p_final or v_inv.is_retainage_release then
    return;
  end if;
  if v_inv.status not in ('submitted', 'approved') then
    raise exception 'This invoice is already closed.';
  end if;
  -- With retainage, the last payment is the one that pays out what was held.
  if p_final and public.sub_invoice_held(v_inv) > 0 then
    if public.is_staff() then
      raise exception 'Retainage is held on this bill, so the last payment is the retainage release.';
    end if;
    return;
  end if;
  update public.sub_invoices set is_final = p_final where id = p_invoice_id;
end;
$$;
revoke execute on function public.set_invoice_final(uuid, boolean) from public, anon;
grant execute on function public.set_invoice_final(uuid, boolean) to authenticated;

-- When the bill changes under a signed waiver, the waiver is void (and kept).
drop trigger sub_invoices_waiver_amount on public.sub_invoices;
drop function public.lien_waivers_amount_changed();
create function public.lien_waivers_bill_changed() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_n int;
begin
  if new.status = 'rejected' and old.status <> 'rejected' then
    update public.lien_waivers set voided_at = now(), void_reason = 'The invoice was sent back'
     where sub_invoice_id = new.id and voided_at is null;
  else
    update public.lien_waivers
       set voided_at = now(),
           void_reason = case when final is distinct from new.is_final then 'Replaced: the type of payment changed' else 'Replaced: the payment amount changed' end
     where sub_invoice_id = new.id and voided_at is null
       and (final is distinct from new.is_final or amount <> new.amount - public.sub_invoice_held(new));
  end if;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    new.waiver_status := public.waiver_status_now(new.id);
  end if;
  return new;
end;
$$;
create trigger sub_invoices_waiver_changed before update of amount, retainage_held, is_final, status on public.sub_invoices
  for each row execute function public.lien_waivers_bill_changed();

-- ---------------------------------------------------------------------------
-- The wording, filled in
-- ---------------------------------------------------------------------------
-- What a job still needs before a waiver on it means anything.
create function public.waiver_job_missing(p_project_id uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[
      case when nullif(trim(p.property_owner), '') is null then 'property owner' end,
      case when nullif(trim(p.address), '') is null and nullif(trim(p.legal_description), '') is null then 'address or legal description' end], null)
    from public.projects p
   where p.id = p_project_id
     and (public.is_staff() or exists (select 1 from public.subcontracts c where c.project_id = p.id and c.sub_id = public.my_sub_id()))
$$;
revoke execute on function public.waiver_job_missing(uuid) from public, anon;
grant execute on function public.waiver_job_missing(uuid) to authenticated;

drop function public.sign_lien_waiver(uuid, text, text, text);
drop function public.lien_waiver_text(uuid, text);

-- Extra work still open on a contract. A no from the office stays listed on
-- progress waivers; on the final one the sub has to list it to keep it.
create function public.waiver_open_items(p_invoice_id uuid) returns text
language sql stable security definer set search_path = public as $$
  with inv as (select * from public.sub_invoices where id = p_invoice_id)
  select string_agg(x.t, '; ' order by x.at) from (
    select r.created_at as at, public.money_text(r.amount) || ' for ' || trim(r.reason) || case when r.status = 'denied' then ' (not approved)' else '' end as t
      from public.sub_extra_requests r, inv
     where r.subcontract_id = inv.subcontract_id and (r.status = 'open' or (r.status = 'denied' and not inv.is_final))
    union all
    select i.created_at, public.money_text(i.extra_denied_amount) || ' for ' || coalesce(nullif(trim(i.extra_reason), ''), 'extra work') || ' (not approved)'
      from public.sub_invoices i, inv
     where i.subcontract_id = inv.subcontract_id and i.extra_denied_amount > 0 and i.status <> 'rejected' and not inv.is_final
  ) x
$$;
revoke execute on function public.waiver_open_items(uuid) from public, anon, authenticated;

create function public.waiver_through(p public.sub_invoices, p_kind text) returns date
language sql stable security definer set search_path = public as $$
  -- The unconditional one covers what its conditional one did. Never past the day it's signed.
  select least(current_date, coalesce(
    (select through_date from public.lien_waivers where p_kind = 'unconditional' and sub_invoice_id = p.id and kind = 'conditional' and voided_at is null),
    case when p.is_final then current_date end, p.period_to, p.invoice_date))
$$;
revoke execute on function public.waiver_through(public.sub_invoices, text) from public, anon, authenticated;

-- p_kept and p_owed are what the sub adds before signing.
create function public.lien_waiver_text(p_invoice_id uuid, p_kind text, p_kept text default null, p_owed text default null) returns text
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
revoke execute on function public.lien_waiver_text(uuid, text, text, text) from public, anon;
grant execute on function public.lien_waiver_text(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Signing
-- ---------------------------------------------------------------------------
-- Is this bill waiting on this kind of waiver? Raises the reason if not.
create function public.waiver_allowed(p public.sub_invoices, p_kind text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_kind is null or p_kind not in ('conditional', 'unconditional') then
    raise exception 'Pick conditional or unconditional.';
  end if;
  if p_kind = 'conditional' and p.status not in ('submitted', 'approved') then
    raise exception 'This invoice isn''t waiting on a conditional waiver.';
  end if;
  if p_kind = 'unconditional' and p.status <> 'paid' then
    raise exception 'The unconditional waiver comes only after you''ve been paid. Before that, it''s the conditional one.';
  end if;
end;
$$;
revoke execute on function public.waiver_allowed(public.sub_invoices, text) from public, anon, authenticated;

-- p_owed: [{"name": "Valley Lumber", "amount": 8200}]
-- p_seen: md5 of the wording the sub had on screen, so nobody signs numbers they didn't read.
create function public.sign_lien_waiver(
  p_invoice_id uuid, p_kind text, p_name text, p_title text, p_cleared boolean default false,
  p_kept text default null, p_owed jsonb default '[]', p_seen text default null, p_ip text default null, p_user_agent text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_id uuid;
  v_owed text;
  v_owed_rows jsonb := coalesce(p_owed, '[]');
  o record;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found or v_inv.sub_id is distinct from public.my_sub_id() then
    raise exception 'Invoice not found';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;
  if nullif(trim(p_title), '') is null then
    raise exception 'Type your title, like Owner.';
  end if;
  perform public.waiver_allowed(v_inv, p_kind);
  if p_kind = 'unconditional' and not coalesce(p_cleared, false) then
    raise exception 'Sign this one only after the money is in your bank and has cleared.';
  end if;
  if exists (select 1 from public.lien_waivers where sub_invoice_id = p_invoice_id and kind = p_kind and voided_at is null) then
    raise exception 'This waiver is already signed.';
  end if;
  if p_seen is not null and p_seen <> md5(public.lien_waiver_text(p_invoice_id, p_kind)) then
    raise exception 'The numbers on this waiver changed while you had it open. Read it again, then sign.';
  end if;
  if length(p_kept) > 600 or jsonb_array_length(v_owed_rows) > 30 then
    raise exception 'That list is too long. Call the office and they''ll help.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_owed_rows) e
              where nullif(trim(e->>'name'), '') is null or coalesce(e->>'amount', '') !~ '^\d{1,9}(\.\d{1,2})?$') then
    raise exception 'Enter a name and an amount for everyone you still owe.';
  end if;
  select string_agg(trim(regexp_replace(e->>'name', '\s+', ' ', 'g')) || ' ' || public.money_text((e->>'amount')::numeric), ', ') into v_owed from jsonb_array_elements(v_owed_rows) e;

  insert into public.lien_waivers (sub_invoice_id, sub_id, project_id, kind, final, amount, retainage_held, through_date, body, kept, listed,
                                   signed_name, signed_title, signed_email, signed_ip, signed_user_agent)
  values (v_inv.id, v_inv.sub_id, v_inv.project_id, p_kind, v_inv.is_final, v_inv.amount - public.sub_invoice_held(v_inv), public.sub_invoice_held(v_inv),
          public.waiver_through(v_inv, p_kind), public.lien_waiver_text(p_invoice_id, p_kind, p_kept, v_owed),
          nullif(concat_ws('; ', public.waiver_open_items(v_inv.id), nullif(trim(p_kept), '')), ''), nullif(trim(p_kept), ''),
          trim(p_name), trim(p_title), (select email from public.profiles where id = auth.uid()), left(p_ip, 100), left(p_user_agent, 400))
  returning id into v_id;
  update public.sub_invoices set waiver_status = public.waiver_status_now(id) where id = p_invoice_id;

  -- The suppliers and subs named here owe us a waiver too, before this bill is paid.
  if p_kind = 'conditional' then
    delete from public.supplier_waivers s
     where s.sub_invoice_id = p_invoice_id and not s.added_by_office and s.document_id is null
       and not exists (select 1 from jsonb_array_elements(v_owed_rows) e where lower(trim(e->>'name')) = lower(s.name));
    for o in select trim(e->>'name') as name, (e->>'amount')::numeric as amount from jsonb_array_elements(v_owed_rows) e loop
      update public.supplier_waivers set amount = o.amount where sub_invoice_id = p_invoice_id and lower(name) = lower(o.name);
      if not found then
        insert into public.supplier_waivers (sub_invoice_id, sub_id, project_id, name, amount)
        values (v_inv.id, v_inv.sub_id, v_inv.project_id, o.name, o.amount);
      end if;
    end loop;
  end if;
  return v_id;
end;
$$;
revoke execute on function public.sign_lien_waiver(uuid, text, text, text, boolean, text, jsonb, text, text, text) from public, anon;
grant execute on function public.sign_lien_waiver(uuid, text, text, text, boolean, text, jsonb, text, text, text) to authenticated;

-- A waiver signed on paper: always with its file. A newer one replaces the older.
drop function public.sub_set_waiver(uuid, text);
create function public.record_paper_waiver(p_invoice_id uuid, p_kind text, p_document_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_id uuid;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found or not (public.is_staff() or v_inv.sub_id = public.my_sub_id()) then
    raise exception 'Invoice not found';
  end if;
  perform public.waiver_allowed(v_inv, p_kind);
  if not exists (select 1 from public.documents where id = p_document_id and sub_invoice_id = p_invoice_id and doc_kind = 'waiver') then
    raise exception 'Add the signed waiver (PDF or photo).';
  end if;
  update public.lien_waivers set voided_at = now(), void_reason = 'Replaced by a newer waiver'
   where sub_invoice_id = p_invoice_id and kind = p_kind and voided_at is null;
  insert into public.lien_waivers (sub_invoice_id, sub_id, project_id, kind, final, amount, retainage_held, through_date, body, signed_how, document_id, signed_email)
  values (v_inv.id, v_inv.sub_id, v_inv.project_id, p_kind, v_inv.is_final, v_inv.amount - public.sub_invoice_held(v_inv), public.sub_invoice_held(v_inv),
          public.waiver_through(v_inv, p_kind), 'Signed on paper. See the file.', 'paper', p_document_id, (select email from public.profiles where id = auth.uid()))
  returning id into v_id;
  update public.sub_invoices set waiver_status = public.waiver_status_now(id) where id = p_invoice_id;
  return v_id;
end;
$$;
revoke execute on function public.record_paper_waiver(uuid, text, uuid) from public, anon;
grant execute on function public.record_paper_waiver(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Supplier waivers
-- ---------------------------------------------------------------------------
create function public.supplier_waiver_file(p_id uuid, p_document_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.supplier_waivers s set document_id = p_document_id, received_at = now()
   where s.id = p_id and (public.is_staff() or s.sub_id = public.my_sub_id())
     and exists (select 1 from public.documents d where d.id = p_document_id and d.sub_invoice_id = s.sub_invoice_id and d.doc_kind = 'supplier_waiver');
  if not found then
    raise exception 'Add the signed waiver (PDF or photo).';
  end if;
end;
$$;
revoke execute on function public.supplier_waiver_file(uuid, uuid) from public, anon;
grant execute on function public.supplier_waiver_file(uuid, uuid) to authenticated;

-- The office asks for one (say, a supplier sent a notice of right to lien), or lets one go.
create function public.ask_supplier_waiver(p_invoice_id uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_id uuid;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id;
  if not found or not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'Enter the supplier''s name.';
  end if;
  insert into public.supplier_waivers (sub_invoice_id, sub_id, project_id, name, added_by_office)
  values (v_inv.id, v_inv.sub_id, v_inv.project_id, trim(p_name), true) returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.ask_supplier_waiver(uuid, text) from public, anon;
grant execute on function public.ask_supplier_waiver(uuid, text) to authenticated;

create function public.skip_supplier_waiver(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Waiver not found';
  end if;
  update public.supplier_waivers set not_needed_at = now() where id = p_id and document_id is null;
end;
$$;
revoke execute on function public.skip_supplier_waiver(uuid) from public, anon;
grant execute on function public.skip_supplier_waiver(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The payment came back
-- ---------------------------------------------------------------------------
-- p_together: every bill paid to this sub with the same check or deposit.
create function public.payment_came_back(p_invoice_id uuid, p_note text, p_together boolean default true) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_ids uuid[];
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status <> 'paid' then
    raise exception 'This invoice isn''t marked paid.';
  end if;
  select array_agg(id) into v_ids from public.sub_invoices
   where id = v_inv.id or (p_together and status = 'paid' and sub_id = v_inv.sub_id and v_inv.paid_ref is not null
                           and paid_date = v_inv.paid_date and paid_ref = v_inv.paid_ref);
  update public.lien_waivers set voided_at = now(), void_reason = 'The payment came back'
   where sub_invoice_id = any(v_ids) and kind = 'unconditional' and voided_at is null;
  update public.sub_invoices
     set status = 'approved', paid_date = null, paid_ref = null, paid_method = null,
         payment_returned_at = now(), payment_returned_note = nullif(trim(p_note), ''), payment_returns = payment_returns + 1,
         waiver_status = case when public.waiver_status_now(id) <> 'none' then public.waiver_status_now(id)
                              when waiver_status = 'none' then 'none' else 'conditional' end
   where id = any(v_ids);
  return v_ids;
end;
$$;
revoke execute on function public.payment_came_back(uuid, text, boolean) from public, anon;
grant execute on function public.payment_came_back(uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- The pay checklist: final waivers, retainage releases and suppliers count too
-- ---------------------------------------------------------------------------
create or replace function public.sub_invoice_pay_blockers_on(p_invoice_id uuid, p_paid_on date) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_set public.company_settings;
  v_out text[] := '{}';
  v_missing text[];
  v_prev text;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id;
  if not found or not public.is_staff() then
    return array['Invoice not found'];
  end if;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select * into v_set from public.company_settings limit 1;
  if v_inv.status = 'submitted' then
    v_out := v_out || 'Approve it first'::text;
  end if;
  if coalesce(v_set.require_signed_contract, true) and v_c.sign_required and v_c.signed_at is null then
    v_out := v_out || 'Subcontract not signed'::text;
  end if;
  if coalesce(v_set.require_paperwork, true) then
    v_missing := public.sub_paperwork_missing(v_inv.sub_id);
    if coalesce(array_length(v_missing, 1), 0) > 0 then
      v_out := v_out || ('Paperwork: ' || array_to_string(v_missing, '; '));
    end if;
  end if;
  if coalesce(v_set.require_pay_waivers, true) then
    if v_inv.waiver_status = 'none' then
      v_out := v_out || case when v_inv.is_final then 'Lien waiver for this invoice (final)' else 'Lien waiver for this invoice' end;
    end if;
    select string_agg(coalesce('#' || p.invoice_no, to_char(p.paid_date, 'Mon DD')), ', ') into v_prev
      from public.sub_invoices p
     where p.subcontract_id = v_inv.subcontract_id and p.id <> v_inv.id
       and p.status = 'paid' and p.waiver_status <> 'unconditional'
       and coalesce(p.paid_date, '-infinity'::date) < coalesce(p_paid_on, current_date);
    if v_prev is not null then
      v_out := v_out || ('Unconditional waiver for the last payment (' || v_prev || ')');
    end if;
    select string_agg(s.name, ', ' order by s.created_at) into v_prev
      from public.supplier_waivers s
     where s.sub_invoice_id = v_inv.id and s.document_id is null and s.not_needed_at is null
       and (s.added_by_office or s.amount >= v_set.supplier_waiver_min);
    if v_prev is not null then
      v_out := v_out || ('Waiver from supplier: ' || v_prev);
    end if;
  end if;
  return v_out;
end;
$$;
