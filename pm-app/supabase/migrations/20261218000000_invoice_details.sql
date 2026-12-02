-- Fuller invoice details: due date, the period of work billed, and a staff
-- note. Subs must give an invoice number, and the same number can't be sent
-- twice by the same sub (rejected ones don't count).
alter table public.sub_invoices
  add column if not exists due_date date,
  add column if not exists period_from date,
  add column if not exists period_to date,
  add column if not exists notes text;

drop function if exists public.submit_sub_invoice(uuid, text, date, numeric, text);
create function public.submit_sub_invoice(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text,
  p_due_date date default null, p_period_from date default null, p_period_to date default null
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
  if p_amount is null or p_amount <= 0 then
    raise exception 'Enter the invoice amount.';
  end if;
  select coalesce(sum(amount), 0) into v_billed from public.sub_invoices
    where subcontract_id = v_c.id and status <> 'rejected' and not is_retainage_release;
  if v_billed + p_amount > v_c.amount then
    raise exception 'That is more than what is left on this contract (%). Ask for a change order first.',
      to_char(v_c.amount - v_billed, 'FM$999,999,990.00');
  end if;
  insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, description,
                                   due_date, period_from, period_to)
  values (v_c.id, v_c.sub_id, v_c.project_id, nullif(trim(p_invoice_no), ''), coalesce(p_invoice_date, current_date),
          round(p_amount, 2), nullif(trim(p_description), ''), p_due_date, p_period_from, p_period_to)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.submit_sub_invoice(uuid, text, date, numeric, text, date, date, date) from public, anon;
grant execute on function public.submit_sub_invoice(uuid, text, date, numeric, text, date, date, date) to authenticated;
