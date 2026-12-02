-- PDF invoices, receipts and photos attached to costs and sub invoices.
-- The file itself lives in storage (Supabase Storage bucket "documents", or
-- .local-data/files in local mode); this table says who may see it.

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  cost_entry_id uuid references public.cost_entries(id) on delete set null,
  sub_invoice_id uuid references public.sub_invoices(id) on delete cascade,
  file_name text not null,
  content_type text not null,
  size_bytes int not null check (size_bytes > 0),
  storage_path text not null unique,
  uploaded_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index documents_cost_idx on public.documents (cost_entry_id);
create index documents_sub_invoice_idx on public.documents (sub_invoice_id);
create index documents_project_idx on public.documents (project_id);

alter table public.documents enable row level security;

create policy documents_staff on public.documents for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
-- A sub sees and adds files only on their own invoices.
create policy documents_sub_read on public.documents for select to authenticated
  using (sub_invoice_id is not null and exists (
    select 1 from public.sub_invoices i where i.id = documents.sub_invoice_id and i.sub_id = public.my_sub_id()));
create policy documents_sub_add on public.documents for insert to authenticated
  with check (
    uploaded_by = auth.uid() and cost_entry_id is null and sub_invoice_id is not null
    and exists (select 1 from public.sub_invoices i
                where i.id = documents.sub_invoice_id and i.sub_id = public.my_sub_id()
                  and i.project_id = documents.project_id));

-- Approving a sub invoice also files its PDF with the new job cost.
create or replace function public.approve_sub_invoice(p_invoice_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_sub text;
  v_cat text;
  v_cost uuid;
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
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select name into v_sub from public.subs where id = v_inv.sub_id;
  select coalesce(category, name) into v_cat from public.budget_lines where id = v_c.budget_line_id;
  insert into public.cost_entries (project_id, budget_line_id, entry_date, vendor, invoice_no, description, category, amount, source)
  values (v_inv.project_id, v_c.budget_line_id, v_inv.invoice_date, v_sub, v_inv.invoice_no,
          coalesce(v_inv.description, v_c.title), coalesce(v_cat, v_c.title), v_inv.amount, 'sub_invoice')
  returning id into v_cost;
  update public.sub_invoices set status = 'approved', cost_entry_id = v_cost where id = p_invoice_id;
  update public.documents set cost_entry_id = v_cost where sub_invoice_id = p_invoice_id;
  return v_cost;
end;
$$;
