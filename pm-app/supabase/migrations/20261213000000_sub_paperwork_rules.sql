-- Subs keep their own paperwork up to date, and can't send an invoice while
-- it's missing or expired (a setting, on by default).

alter table public.subs add column workers_comp_exempt boolean not null default false;
alter table public.company_settings add column require_paperwork boolean not null default true;

-- What a sub still owes us, as plain sentences. Empty when they're all set.
create function public.sub_paperwork_missing(p_sub_id uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[
    case when s.insurance_expires is null then 'Liability insurance certificate and its end date'
         when s.insurance_expires < current_date then 'Liability insurance (expired ' || to_char(s.insurance_expires, 'Mon DD, YYYY') || ')' end,
    case when s.workers_comp_exempt then null
         when s.workers_comp_expires is null then 'Workers comp end date (or check "no employees")'
         when s.workers_comp_expires < current_date then 'Workers comp (expired ' || to_char(s.workers_comp_expires, 'Mon DD, YYYY') || ')' end,
    case when not s.w9_received then 'W-9' end
  ], null)
  from public.subs s
  where s.id = p_sub_id and (public.is_staff() or p_sub_id = public.my_sub_id());
$$;
revoke execute on function public.sub_paperwork_missing(uuid) from public, anon;
grant execute on function public.sub_paperwork_missing(uuid) to authenticated;

-- A sub updates their own dates (they can't edit anything else on their record).
create function public.sub_update_paperwork(p_insurance_expires date, p_workers_comp_expires date, p_workers_comp_exempt boolean)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.my_sub_id() is null then
    raise exception 'Only a sub can do this.';
  end if;
  update public.subs
    set insurance_expires = coalesce(p_insurance_expires, insurance_expires),
        workers_comp_expires = coalesce(p_workers_comp_expires, workers_comp_expires),
        workers_comp_exempt = coalesce(p_workers_comp_exempt, workers_comp_exempt)
    where id = public.my_sub_id();
end;
$$;
revoke execute on function public.sub_update_paperwork(date, date, boolean) from public, anon;
grant execute on function public.sub_update_paperwork(date, date, boolean) to authenticated;

-- A W-9 file from the sub counts as received.
create function public.mark_w9_on_upload() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.doc_kind = 'w9' and new.sub_id is not null then
    update public.subs set w9_received = true where id = new.sub_id;
  end if;
  return new;
end;
$$;
create trigger documents_w9_received after insert on public.documents
  for each row execute function public.mark_w9_on_upload();

-- Billing: a sub with missing or expired paperwork can't send an invoice.
-- (Staff entering one for them still can.)
create or replace function public.submit_sub_invoice(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_billed numeric;
  v_id uuid;
  v_missing text[];
begin
  select * into v_c from public.subcontracts where id = p_subcontract_id;
  if not found or (v_c.sub_id is distinct from public.my_sub_id() and not public.is_staff()) then
    raise exception 'Contract not found';
  end if;
  if not public.is_staff() and coalesce((select require_paperwork from public.company_settings limit 1), true) then
    v_missing := public.sub_paperwork_missing(v_c.sub_id);
    if coalesce(array_length(v_missing, 1), 0) > 0 then
      raise exception 'Please update your paperwork before sending an invoice. Still needed: %.', array_to_string(v_missing, '; ');
    end if;
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Enter the invoice amount.';
  end if;
  select coalesce(sum(amount), 0) into v_billed from public.sub_invoices
    where subcontract_id = v_c.id and status <> 'rejected' and not is_retainage_release;
  if v_billed + p_amount > v_c.amount then
    raise exception 'That is more than what is left on this contract (%). Ask for a change order first.',
      to_char(v_c.amount - v_billed, 'FM$999,999,990.00');
  end if;
  insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, description)
  values (v_c.id, v_c.sub_id, v_c.project_id, nullif(trim(p_invoice_no), ''), coalesce(p_invoice_date, current_date),
          round(p_amount, 2), nullif(trim(p_description), ''))
  returning id into v_id;
  return v_id;
end;
$$;
