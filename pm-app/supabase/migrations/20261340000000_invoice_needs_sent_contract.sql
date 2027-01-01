-- A sub can only invoice a contract that was sent to them. A draft contract is
-- hidden from the sub, so to them it doesn't exist. Before this, a draft was
-- only stopped by the signature rule, which can be turned off in Settings.
-- Everything else is the same as before.
create or replace function public.sub_invoice_needs_signature() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
begin
  if public.is_staff() or new.is_retainage_release then
    return new;
  end if;
  select * into v_c from public.subcontracts where id = new.subcontract_id;
  if v_c.sent_at is null then
    raise exception 'Contract not found';
  end if;
  if coalesce((select require_signed_contract from public.company_settings limit 1), true)
     and v_c.sign_required and v_c.signed_at is null then
    raise exception 'Please sign your contract for "%" first. Open it under My work and sign at the bottom.', v_c.title;
  end if;
  return new;
end;
$$;
