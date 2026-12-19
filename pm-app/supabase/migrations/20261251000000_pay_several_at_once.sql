-- Paying several bills from the same sub with one check.
-- The pay checklist wants the sub's unconditional waiver for their LAST payment
-- before the next one goes out. Bills paid together (same day) are one payment,
-- so one of them no longer blocks the others. A payment from an earlier day
-- still needs its unconditional waiver first, same as before.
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
  if coalesce(v_set.require_pay_waivers, true) and not v_inv.is_retainage_release then
    if v_inv.waiver_status = 'none'
       and not exists (select 1 from public.documents where sub_invoice_id = v_inv.id and doc_kind = 'waiver') then
      v_out := v_out || 'Lien waiver for this invoice'::text;
    end if;
    select string_agg(coalesce('#' || p.invoice_no, to_char(p.paid_date, 'Mon DD')), ', ') into v_prev
      from public.sub_invoices p
     where p.subcontract_id = v_inv.subcontract_id and p.id <> v_inv.id
       and p.status = 'paid' and p.waiver_status <> 'unconditional'
       and coalesce(p.paid_date, '-infinity'::date) < coalesce(p_paid_on, current_date);
    if v_prev is not null then
      v_out := v_out || ('Unconditional waiver for the last payment (' || v_prev || ')');
    end if;
  end if;
  return v_out;
end;
$$;
revoke execute on function public.sub_invoice_pay_blockers_on(uuid, date) from public, anon;
grant execute on function public.sub_invoice_pay_blockers_on(uuid, date) to authenticated;

-- The checklist on each bill: as if paid today.
create or replace function public.sub_invoice_pay_blockers(p_invoice_id uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select public.sub_invoice_pay_blockers_on(p_invoice_id, current_date);
$$;

-- The gate: checks against the date the bill is marked paid.
create or replace function public.sub_invoice_pay_gate() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_block text[];
  v_sub text;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    v_block := array_remove(public.sub_invoice_pay_blockers_on(new.id, coalesce(new.paid_date, current_date)), 'Approve it first');
    if coalesce(array_length(v_block, 1), 0) > 0 then
      select name into v_sub from public.subs where id = new.sub_id;
      raise exception 'Not ready to pay % invoice %: %.', v_sub, coalesce(new.invoice_no, ''), array_to_string(v_block, '; ');
    end if;
  end if;
  return new;
end;
$$;
