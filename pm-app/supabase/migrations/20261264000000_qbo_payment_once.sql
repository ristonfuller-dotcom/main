-- Record what a client paid in QuickBooks, once. The invoice is locked, the money
-- already recorded here is added up, and only the difference is inserted, all in one
-- step. Two syncs at the same moment wait for each other, so neither can count
-- the same money twice. Returns the amount recorded (0 when nothing was new).
create function public.record_qbo_payment(p_invoice uuid, p_paid_total numeric, p_paid_date date, p_reference text)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  here numeric;
  diff numeric;
begin
  if not public.is_staff() then
    raise exception 'Only staff can record payments';
  end if;
  perform 1 from public.client_invoices where id = p_invoice for update;
  if not found then
    return 0;
  end if;
  select coalesce(sum(amount), 0) into here from public.client_payments where invoice_id = p_invoice;
  diff := round(coalesce(p_paid_total, 0) - here, 2);
  if diff <= 0 then
    return 0;
  end if;
  insert into public.client_payments (invoice_id, amount, paid_date, method, reference)
  values (p_invoice, diff, coalesce(p_paid_date, current_date), 'QuickBooks', left(p_reference, 200));
  return diff;
end;
$$;
revoke all on function public.record_qbo_payment(uuid, numeric, date, text) from public, anon;
grant execute on function public.record_qbo_payment(uuid, numeric, date, text) to authenticated;
