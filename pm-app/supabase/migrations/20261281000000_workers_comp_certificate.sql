-- Some subs carry workers comp with a different insurer, on its own certificate.
-- One certificate that shows both is still doc_kind 'insurance'; a separate one is
-- 'workers_comp', so it never stands in for the liability certificate (draw packets, reports).
alter table public.documents drop constraint documents_doc_kind_check;
alter table public.documents add constraint documents_doc_kind_check
  check (doc_kind in ('file', 'invoice', 'waiver', 'insurance', 'w9', 'photo', 'bid_doc', 'bid', 'greeting_audio', 'greeting_voice', 'greeting_night', 'workers_comp'));

-- Same rule as before, with the new kind added.
drop policy documents_sub_own_add on public.documents;
create policy documents_sub_own_add on public.documents for insert to authenticated
  with check (uploaded_by = auth.uid() and sub_id is not null and sub_id = public.my_sub_id()
              and project_id is null and sub_invoice_id is null and cost_entry_id is null
              and doc_kind in ('insurance', 'workers_comp', 'w9'));

-- Same checks as before; the workers comp line now says "no employees" is an answer.
create or replace function public.sub_paperwork_missing(p_sub_id uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[
    case when s.insurance_expires is null then 'Liability insurance certificate and its end date'
         when s.insurance_expires < current_date then 'Liability insurance (expired ' || to_char(s.insurance_expires, 'Mon DD, YYYY') || ')' end,
    case when s.workers_comp_exempt then null
         when s.workers_comp_expires is null then 'Workers comp (pick "I have no employees", or enter its end date)'
         when s.workers_comp_expires < current_date then 'Workers comp (expired ' || to_char(s.workers_comp_expires, 'Mon DD, YYYY') || ')' end,
    case when not s.w9_received then 'W-9' end
  ], null)
  from public.subs s
  where s.id = p_sub_id and (public.is_staff() or p_sub_id = public.my_sub_id());
$$;
