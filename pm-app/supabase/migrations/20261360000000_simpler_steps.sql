-- Fewer steps for subs and the office.
--   1. A sub reads and signs the conditional waiver while sending the invoice.
--      The unconditional one still comes after they're paid.
--   2. Who an invoice should be made out to (the property's owner and address),
--      and whether the PDF the sub sent says so.
--   3. A job moves along by itself: a signed contract ends the bidding, the
--      first started task makes it Building.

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
