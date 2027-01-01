-- A typed date isn't proof of insurance: a sub needs the certificate itself on
-- file before they can send an invoice. One certificate can cover both liability
-- and workers comp, and a sub with no employees needs nothing for workers comp.
--
-- This is only about sending invoices. Paying a bill that is already in follows
-- the same checklist as before (sub_paperwork_missing is unchanged).

-- When the sub moved a date later themselves. That is a renewal, so the old
-- certificate doesn't prove it. A date set by staff clears it.
alter table public.subs
  add column insurance_extended_at timestamptz,
  add column workers_comp_extended_at timestamptz;

create function public.sub_dates_extended() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_by_sub boolean := coalesce(public.my_sub_id() = new.id, false) and not public.is_staff();
begin
  if new.insurance_expires is distinct from old.insurance_expires then
    new.insurance_extended_at := case when not v_by_sub then null
      when new.insurance_expires > old.insurance_expires then now() else old.insurance_extended_at end;
  end if;
  if new.workers_comp_expires is distinct from old.workers_comp_expires then
    new.workers_comp_extended_at := case when not v_by_sub then null
      when new.workers_comp_expires > old.workers_comp_expires then now() else old.workers_comp_extended_at end;
  end if;
  return new;
end;
$$;
create trigger subs_dates_extended before update of insurance_expires, workers_comp_expires on public.subs
  for each row execute function public.sub_dates_extended();

-- Certificates we only have a date for. Missing and expired dates are already
-- listed by sub_paperwork_missing, so they aren't repeated here. A certificate
-- sent up to a week before its date was typed (or fixed) counts for that date.
create function public.sub_certificates_missing(p_sub_id uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[
    case when s.insurance_expires >= current_date and not exists (
           select 1 from public.documents d where d.sub_id = s.id and d.doc_kind = 'insurance'
              and d.created_at >= coalesce(s.insurance_extended_at - interval '7 days', '-infinity'))
         then case when s.insurance_extended_at is null then 'Liability insurance certificate (we have the date, send the file)'
                   else 'Liability insurance: your new certificate (we have the new date, send the file)' end end,
    case when not s.workers_comp_exempt and s.workers_comp_expires >= current_date and s.workers_comp_extended_at is not null
          and not exists (
           select 1 from public.documents d where d.sub_id = s.id and d.doc_kind in ('insurance', 'workers_comp')
              and d.created_at >= s.workers_comp_extended_at - interval '7 days')
         then 'Workers comp: your new certificate (we have the new date, send the file)' end
  ], null)
  from public.subs s
  where s.id = p_sub_id and (public.is_staff() or p_sub_id = public.my_sub_id());
$$;
revoke execute on function public.sub_certificates_missing(uuid) from public, anon;
grant execute on function public.sub_certificates_missing(uuid) to authenticated;

create function public.sub_invoice_needs_certificate() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_missing text[];
begin
  if public.is_staff() or new.is_retainage_release
     or not coalesce((select require_paperwork from public.company_settings limit 1), true) then
    return new;
  end if;
  v_missing := public.sub_certificates_missing(new.sub_id);
  if coalesce(array_length(v_missing, 1), 0) > 0 then
    raise exception 'Please update your paperwork before sending an invoice. Still needed: %.', array_to_string(v_missing, '; ');
  end if;
  return new;
end;
$$;
create trigger sub_invoices_certificate before insert on public.sub_invoices
  for each row execute function public.sub_invoice_needs_certificate();
