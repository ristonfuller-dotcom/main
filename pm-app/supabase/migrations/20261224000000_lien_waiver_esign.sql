-- Lien waivers filled in by the app and signed in the sub portal.
--   * When a sub sends an invoice, the app fills a conditional waiver from it
--     (sub, owner, job, address, invoice #, amount, work-through date). The sub
--     reads it and signs by typing their name, like the subcontract.
--   * Once the bill is marked paid, the app fills the unconditional waiver for
--     that payment (amount, check #, paid date) and the sub signs that too.
--   * The signed wording is frozen in lien_waivers.body and can't be changed.
--   * Uploading a signed PDF or photo still works as a fallback.
-- Alaska (AS 34.35.117): no statutory form, no notary; a written, signed waiver
-- is binding, and can't cover anything furnished after the day it's signed, so
-- the through date is never later than the signing date. The wording below is
-- a plain draft: have an attorney review it (Settings > Lien waiver wording).

alter table public.projects add column property_owner text;

alter table public.company_settings
  add column waiver_conditional_text text not null default
'When the Claimant receives payment of {amount} for the invoice above, and any check has cleared the bank, the Claimant waives and releases any mechanic''s lien, stop notice and any other claim against the property above and the Owner for labor, services, equipment and materials furnished to this job through {through}.

This waiver has no effect until the Claimant has actually been paid. It does not cover retainage, extra work not yet billed, disputed claims, or anything furnished after {through}.

The Claimant confirms that everyone it hired for this work (its workers, its subcontractors and its suppliers) has been paid, or will be paid out of this payment.',
  add column waiver_unconditional_text text not null default
'The Claimant has been paid {amount} ({check}, paid {paid_date}) for the invoice above. The Claimant unconditionally waives and releases any mechanic''s lien, stop notice and any other claim against the property above and the Owner for labor, services, equipment and materials furnished to this job through {through}, up to the amount paid.

This waiver does not cover retainage, extra work not yet billed, disputed claims, or anything furnished after {through}.

The Claimant confirms that everyone it hired for this work (its workers, its subcontractors and its suppliers) has been paid, or will be paid out of this payment.

NOTICE: This waiver is unconditional. Sign it only after you have actually been paid.';

create table public.lien_waivers (
  id uuid primary key default gen_random_uuid(),
  sub_invoice_id uuid not null references public.sub_invoices(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null check (kind in ('conditional', 'unconditional')),
  amount numeric(12,2) not null,
  through_date date not null,
  body text not null,
  signed_name text not null,
  signed_title text,
  signed_at timestamptz not null default now(),
  signed_how text not null default 'portal',
  unique (sub_invoice_id, kind)
);
create index lien_waivers_project_idx on public.lien_waivers (project_id);
create index lien_waivers_sub_idx on public.lien_waivers (sub_id);
alter table public.lien_waivers enable row level security;
-- Read-only through the API: rows are written by sign_lien_waiver() only.
create policy lien_waivers_staff on public.lien_waivers for select to authenticated using (public.is_staff());
create policy lien_waivers_sub on public.lien_waivers for select to authenticated using (sub_id = public.my_sub_id());

-- The waiver wording, filled in from one invoice. Staff, or the invoice's own sub.
create function public.lien_waiver_text(p_invoice_id uuid, p_kind text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_sub public.subs;
  v_job public.projects;
  v_set public.company_settings;
  v_owner text;
  v_through date;
  v_money text;
  v_title text;
  v_tpl text;
  v_check text;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id;
  if not found or not (public.is_staff() or v_inv.sub_id = public.my_sub_id()) then
    raise exception 'Invoice not found';
  end if;
  if p_kind not in ('conditional', 'unconditional') then
    raise exception 'Pick conditional or unconditional.';
  end if;
  select * into v_sub from public.subs where id = v_inv.sub_id;
  select * into v_job from public.projects where id = v_inv.project_id;
  select * into v_set from public.company_settings limit 1;
  v_owner := coalesce(nullif(trim(v_job.property_owner), ''), nullif(nullif(trim(v_set.name), ''), 'Your Company'), 'Owner');
  -- Alaska: a waiver can't reach past the day it's signed.
  v_through := least(coalesce(v_inv.period_to, v_inv.invoice_date), current_date);
  v_money := to_char(v_inv.amount, 'FM$999,999,990.00');
  v_check := case when nullif(trim(v_inv.paid_ref), '') is null then 'check # not entered'
                  when v_inv.paid_ref ~* '^\s*(check|chk|ck|ach|wire|#)' then trim(v_inv.paid_ref)
                  else 'check #' || trim(v_inv.paid_ref) end;
  if p_kind = 'conditional' then
    v_title := 'CONDITIONAL WAIVER AND RELEASE ON PROGRESS PAYMENT';
    v_tpl := v_set.waiver_conditional_text;
  else
    v_title := 'UNCONDITIONAL WAIVER AND RELEASE ON PROGRESS PAYMENT';
    v_tpl := v_set.waiver_unconditional_text;
  end if;
  v_tpl := replace(v_tpl, '{amount}', v_money);
  v_tpl := replace(v_tpl, '{through}', to_char(v_through, 'FMMonth FMDD, YYYY'));
  v_tpl := replace(v_tpl, '{check}', v_check);
  v_tpl := replace(v_tpl, '{paid_date}', coalesce(to_char(v_inv.paid_date, 'FMMonth FMDD, YYYY'), 'date not entered'));
  v_tpl := replace(v_tpl, '{claimant}', v_sub.name);
  v_tpl := replace(v_tpl, '{owner}', v_owner);
  v_tpl := replace(v_tpl, '{job}', v_job.name);
  return v_title || E'\n\n'
    || 'Claimant: ' || v_sub.name || E'\n'
    || 'Owner: ' || v_owner || E'\n'
    || 'Job: ' || v_job.name || E'\n'
    || 'Property: ' || coalesce(nullif(trim(v_job.address), ''), v_job.name) || E'\n'
    || 'Invoice: ' || coalesce('#' || nullif(trim(v_inv.invoice_no), ''), '(no number)')
      || ' dated ' || to_char(v_inv.invoice_date, 'FMMonth FMDD, YYYY')
      || coalesce(', work ' || to_char(v_inv.period_from, 'FMMon FMDD') || ' to ' || to_char(v_inv.period_to, 'FMMon FMDD, YYYY'), '') || E'\n'
    || 'Amount: ' || v_money || E'\n'
    || 'Work through: ' || to_char(v_through, 'FMMonth FMDD, YYYY')
    || E'\n\n' || v_tpl;
end;
$$;
revoke execute on function public.lien_waiver_text(uuid, text) from public, anon;
grant execute on function public.lien_waiver_text(uuid, text) to authenticated;

-- The sub signs the filled-in waiver by typing their name.
create function public.sign_lien_waiver(p_invoice_id uuid, p_kind text, p_name text, p_title text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_id uuid;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found or v_inv.sub_id is distinct from public.my_sub_id() then
    raise exception 'Invoice not found';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;
  if p_kind = 'conditional' and v_inv.status not in ('submitted', 'approved') then
    raise exception 'This invoice isn''t waiting on a conditional waiver.';
  end if;
  if p_kind = 'unconditional' and v_inv.status <> 'paid' then
    raise exception 'Sign the unconditional waiver only after you''ve been paid.';
  end if;
  if exists (select 1 from public.lien_waivers where sub_invoice_id = p_invoice_id and kind = p_kind) then
    raise exception 'This waiver is already signed.';
  end if;
  insert into public.lien_waivers (sub_invoice_id, sub_id, project_id, kind, amount, through_date, body, signed_name, signed_title)
  values (v_inv.id, v_inv.sub_id, v_inv.project_id, p_kind, v_inv.amount,
          least(coalesce(v_inv.period_to, v_inv.invoice_date), current_date),
          public.lien_waiver_text(p_invoice_id, p_kind), trim(p_name), nullif(trim(p_title), ''))
  returning id into v_id;
  -- Never step back from unconditional to conditional.
  update public.sub_invoices
     set waiver_status = case when waiver_status = 'unconditional' then 'unconditional' else p_kind end
   where id = p_invoice_id;
  return v_id;
end;
$$;
revoke execute on function public.sign_lien_waiver(uuid, text, text, text) from public, anon;
grant execute on function public.sign_lien_waiver(uuid, text, text, text) to authenticated;

-- If the office changes an invoice's amount, a signed waiver for the old amount
-- no longer matches, so it's dropped and the sub is asked to sign again.
create function public.lien_waivers_amount_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.amount is distinct from old.amount
     and exists (select 1 from public.lien_waivers where sub_invoice_id = new.id) then
    delete from public.lien_waivers where sub_invoice_id = new.id and amount <> new.amount;
    new.waiver_status := case
      when exists (select 1 from public.lien_waivers where sub_invoice_id = new.id and kind = 'unconditional') then 'unconditional'
      when exists (select 1 from public.lien_waivers where sub_invoice_id = new.id and kind = 'conditional') then 'conditional'
      when exists (select 1 from public.documents where sub_invoice_id = new.id and doc_kind = 'waiver') then new.waiver_status
      else 'none' end;
  end if;
  return new;
end;
$$;
create trigger sub_invoices_waiver_amount before update of amount on public.sub_invoices
  for each row execute function public.lien_waivers_amount_changed();
