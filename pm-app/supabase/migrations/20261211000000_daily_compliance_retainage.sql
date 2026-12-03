-- Today page (daily list), sub paperwork (lien waivers, insurance, W-9),
-- and optional retainage.

-- ---------------------------------------------------------------------------
-- Daily list: to-dos can be general (no job) and planned for a day.
-- ---------------------------------------------------------------------------
alter table public.todos alter column project_id drop not null;
alter table public.todos add column planned_for date;
alter table public.todos add column created_by uuid default auth.uid();
create index todos_planned_idx on public.todos (planned_for) where done_at is null;

-- ---------------------------------------------------------------------------
-- Sub paperwork
-- ---------------------------------------------------------------------------
alter table public.subs add column insurance_expires date;
alter table public.subs add column workers_comp_expires date;
alter table public.subs add column w9_received boolean not null default false;
alter table public.subs add column license_no text;

-- Files can belong to a sub (insurance certificate, W-9) instead of a job.
alter table public.documents alter column project_id drop not null;
alter table public.documents add column sub_id uuid references public.subs(id) on delete cascade;
alter table public.documents add column doc_kind text not null default 'file'
  check (doc_kind in ('file', 'invoice', 'waiver', 'insurance', 'w9', 'photo'));
create index documents_sub_idx on public.documents (sub_id);

-- A sub sees and adds their own insurance certificate and W-9.
create policy documents_sub_own_read on public.documents for select to authenticated
  using (sub_id is not null and sub_id = public.my_sub_id());
create policy documents_sub_own_add on public.documents for insert to authenticated
  with check (uploaded_by = auth.uid() and sub_id is not null and sub_id = public.my_sub_id()
              and project_id is null and sub_invoice_id is null and cost_entry_id is null
              and doc_kind in ('insurance', 'w9'));

-- Lien waiver on each sub invoice.
alter table public.sub_invoices add column waiver_status text not null default 'none'
  check (waiver_status in ('none', 'conditional', 'unconditional'));

alter table public.company_settings add column require_waiver boolean not null default false;
alter table public.company_settings add column retainage_enabled boolean not null default false;

-- ---------------------------------------------------------------------------
-- Retainage (optional; off unless turned on in Settings)
-- ---------------------------------------------------------------------------
alter table public.subcontracts add column retainage_pct numeric(5,2) not null default 0
  check (retainage_pct >= 0 and retainage_pct <= 50);
alter table public.sub_invoices add column retainage_held numeric(12,2) not null default 0;
alter table public.sub_invoices add column is_retainage_release boolean not null default false;

-- Billing limit: a retainage release isn't new billing.
create or replace function public.submit_sub_invoice(
  p_subcontract_id uuid, p_invoice_no text, p_invoice_date date, p_amount numeric, p_description text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_billed numeric;
  v_id uuid;
begin
  select * into v_c from public.subcontracts where id = p_subcontract_id;
  if not found or (v_c.sub_id is distinct from public.my_sub_id() and not public.is_staff()) then
    raise exception 'Contract not found';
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

-- Approve: waiver rule, retainage, then the job cost (full amount: it is the true cost).
create or replace function public.approve_sub_invoice(p_invoice_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub text;
  v_cat text;
  v_cost uuid;
  v_require boolean;
  v_ret boolean;
begin
  if not public.is_staff() then
    raise exception 'Invoice not found';
  end if;
  select * into v_inv from public.sub_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if v_inv.status <> 'submitted' then
    raise exception 'Only a new invoice can be approved.';
  end if;
  select coalesce(require_waiver, false), coalesce(retainage_enabled, false) into v_require, v_ret from public.company_settings limit 1;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select name into v_sub from public.subs where id = v_inv.sub_id;
  if v_require and v_inv.waiver_status = 'none'
     and not exists (select 1 from public.documents where sub_invoice_id = p_invoice_id and doc_kind = 'waiver') then
    raise exception '% invoice % has no lien waiver yet. Add one, or turn off the waiver rule in Settings.',
      v_sub, coalesce(v_inv.invoice_no, '');
  end if;
  select coalesce(category, name) into v_cat from public.budget_lines where id = v_c.budget_line_id;
  insert into public.cost_entries (project_id, budget_line_id, entry_date, vendor, invoice_no, description, category, amount, source)
  values (v_inv.project_id, v_c.budget_line_id, v_inv.invoice_date, v_sub, v_inv.invoice_no,
          coalesce(v_inv.description, v_c.title), coalesce(v_cat, v_c.title), v_inv.amount, 'sub_invoice')
  returning id into v_cost;
  update public.sub_invoices
    set status = 'approved', cost_entry_id = v_cost,
        retainage_held = case when v_ret then round(amount * coalesce(v_c.retainage_pct, 0) / 100, 2) else 0 end
    where id = p_invoice_id;
  update public.documents set cost_entry_id = v_cost where sub_invoice_id = p_invoice_id and doc_kind <> 'waiver';
  return v_cost;
end;
$$;

-- Pay out what was held on a contract, as one approved bill (no new job cost).
create function public.release_retainage(p_subcontract_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_held numeric;
  v_released numeric;
  v_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Contract not found';
  end if;
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  select coalesce(sum(retainage_held), 0) into v_held from public.sub_invoices
    where subcontract_id = v_c.id and status in ('approved', 'paid') and not is_retainage_release;
  select coalesce(sum(amount), 0) into v_released from public.sub_invoices
    where subcontract_id = v_c.id and status <> 'rejected' and is_retainage_release;
  if v_held - v_released <= 0 then
    raise exception 'Nothing is held on this contract.';
  end if;
  insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, description,
                                   status, is_retainage_release, waiver_status)
  values (v_c.id, v_c.sub_id, v_c.project_id, null, current_date, v_held - v_released, 'Retainage release',
          'approved', true, 'none')
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.release_retainage(uuid) from public, anon;
grant execute on function public.release_retainage(uuid) to authenticated;
