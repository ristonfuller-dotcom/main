-- Signed contracts stay exactly as signed.
--   1. The page both sides read comes from one function. Signing saves that
--      page on the contract, so a later rename, new address or moved schedule
--      never changes what was signed.
--   2. A signed contract's price and signature can't be edited, and neither it
--      nor its job can be deleted. Change orders still move the running total.
--   3. We sign too. Every signature keeps the name, title, time, IP and device,
--      and signing stops if the contract changed while it was being read.
--   4. A change staff start on a signed subcontract waits for the sub's OK.
--   5. Subs give their legal name and Alaska contractor registration once.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
alter table public.subcontracts
  add column signed_title text,
  add column signed_ip text,
  add column signed_user_agent text,
  add column signed_doc jsonb,
  add column company_signed_name text,
  add column company_signed_title text,
  add column company_signed_at timestamptz,
  add column company_signed_ip text,
  add column company_signed_user_agent text;

alter table public.owner_contracts
  add column signed_title text,
  add column signed_doc jsonb,
  add column company_signed_name text,
  add column company_signed_title text,
  add column company_signed_at timestamptz,
  add column company_signed_ip text,
  add column company_signed_user_agent text;

-- The company that signs (and pays) on this job, when it isn't the one in
-- Settings. Its own registration number goes with it.
alter table public.projects
  add column signing_company text,
  add column signing_company_license text;

create function public.contract_company(p_project uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'name', coalesce(nullif(trim(p.signing_company), ''), k.name),
    'license_no', case when nullif(trim(p.signing_company), '') is null then k.license_no else nullif(trim(p.signing_company_license), '') end,
    'phone', k.phone, 'email', k.email, 'address', k.address)
  from public.projects p left join public.company_settings k on true
  where p.id = p_project limit 1
$$;
revoke execute on function public.contract_company(uuid) from public, anon, authenticated;

alter table public.subs
  add column legal_name text,
  add column license_not_needed boolean not null default false;

-- A scan of a contract signed on paper. Staff only, like other job files,
-- except that the sub or owner can open the one for their own contract.
alter table public.documents
  add column subcontract_id uuid references public.subcontracts(id) on delete cascade,
  add column owner_contract_id uuid references public.owner_contracts(id) on delete cascade;
create index documents_subcontract_idx on public.documents (subcontract_id) where subcontract_id is not null;
create index documents_owner_contract_idx on public.documents (owner_contract_id) where owner_contract_id is not null;
create policy documents_sub_contract_scan on public.documents for select to authenticated
  using (subcontract_id is not null and exists (
    select 1 from public.subcontracts c
     where c.id = documents.subcontract_id and c.sub_id = public.my_sub_id() and c.sent_at is not null));
create policy documents_client_contract_scan on public.documents for select to authenticated
  using (owner_contract_id is not null and exists (
    select 1 from public.owner_contracts c join public.projects p on p.id = c.project_id
     where c.id = documents.owner_contract_id and c.sent_at is not null
       and p.client_id is not null and p.client_id = public.my_client_id()));

-- ---------------------------------------------------------------------------
-- 1. The page, as data
-- ---------------------------------------------------------------------------
-- Internal: callers check who is asking. Takes the row, so a trigger can pass
-- the version that is about to be saved.
create function public.build_subcontract_doc(c public.subcontracts) returns jsonb
language sql stable security definer set search_path = public as $$
  with ch as (
    select coalesce(sum(sub_change), 0) as total from public.change_orders
     where subcontract_id = c.id and status = 'approved'
  ), bid as (
    select b.id, b.notes, b.exclusions from public.sub_bids b
     where b.scope_id = c.scope_id and b.sub_id = c.sub_id limit 1
  )
  select jsonb_build_object(
    'title', c.title,
    -- The price before change orders. "changes" is what they add up to so far.
    'amount', c.amount - ch.total,
    'changes', ch.total,
    'created_at', c.created_at,
    'terms', c.terms,
    'scope_of_work', c.scope_of_work,
    'start_date', c.start_date,
    'finish_date', c.finish_date,
    'special_terms', c.special_terms,
    'retainage_pct', case when (select retainage_enabled from public.company_settings limit 1) then coalesce(c.retainage_pct, 0) else 0 end,
    -- legal_description is read this way so it can be added by another update.
    'job', (select jsonb_build_object('name', p.name, 'address', p.address, 'property_owner', p.property_owner,
                                      'legal_description', to_jsonb(p) ->> 'legal_description')
              from public.projects p where p.id = c.project_id),
    'sub', (select jsonb_build_object('name', coalesce(nullif(trim(s.legal_name), ''), s.name), 'contact_name', s.contact_name, 'email', s.email,
                                      'phone', s.phone, 'address', s.address, 'license_no', s.license_no)
              from public.subs s where s.id = c.sub_id),
    'company', public.contract_company(c.project_id),
    'scope', (select jsonb_build_object('description', s.description) from public.scopes s where s.id = c.scope_id),
    'bid', (select jsonb_build_object('notes', bid.notes, 'exclusions', bid.exclusions) from bid),
    'checklist', coalesce((
      select jsonb_agg(jsonb_build_object('label', i.label, 'is_alternate', i.is_alternate, 'answer', a.answer, 'amount', a.amount) order by i.sort, i.id)
        from public.scope_items i left join public.bid_item_answers a on a.item_id = i.id and a.bid_id = (select id from bid)
       where i.scope_id = c.scope_id), '[]'::jsonb),
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object('name', d.file_name, 'added', d.created_at) order by d.created_at, d.id)
        from public.documents d
       where d.project_id = c.project_id and d.doc_kind = 'bid_doc' and (d.scope_id is null or d.scope_id = c.scope_id)), '[]'::jsonb),
    'schedule', coalesce((
      select jsonb_agg(jsonb_build_object('name', t.name, 'start_date', t.start_date, 'end_date', t.end_date) order by t.start_date, t.id)
        from public.schedule_tasks t where t.project_id = c.project_id and t.sub_id = c.sub_id), '[]'::jsonb))
  from ch
$$;
revoke execute on function public.build_subcontract_doc(public.subcontracts) from public, anon, authenticated;

create function public.build_owner_contract_doc(c public.owner_contracts) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'kind', c.kind, 'amount', c.amount, 'fee_percent', c.fee_percent,
    'scope_of_work', c.scope_of_work, 'exclusions', c.exclusions, 'payment_terms', c.payment_terms,
    'start_date', c.start_date, 'finish_date', c.finish_date, 'special_terms', c.special_terms, 'terms', c.terms,
    'job', (select jsonb_build_object('name', p.name, 'address', p.address, 'property_owner', p.property_owner,
                                      'legal_description', to_jsonb(p) ->> 'legal_description')
              from public.projects p where p.id = c.project_id),
    'owner', (select jsonb_build_object('name', k.name, 'email', k.email, 'phone', k.phone, 'address', k.address)
                from public.projects p join public.clients k on k.id = p.client_id where p.id = c.project_id),
    'company', public.contract_company(c.project_id),
    'allowances', coalesce((
      select jsonb_agg(jsonb_build_object('item', s.item, 'amount', s.allowance) order by s.sort, s.id)
        from public.selections s where s.project_id = c.project_id and s.allowance > 0), '[]'::jsonb),
    -- Only files the owner can already open.
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object('name', d.file_name, 'added', d.created_at) order by d.created_at, d.id)
        from public.documents d
       where d.project_id = c.project_id and d.shared_with_client and d.doc_kind <> 'photo'), '[]'::jsonb))
$$;
revoke execute on function public.build_owner_contract_doc(public.owner_contracts) from public, anon, authenticated;

-- What the page shows. "seen" goes back with the signature, so nobody signs a
-- version they didn't read.
create function public.subcontract_doc(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c public.subcontracts;
  d jsonb;
begin
  select * into c from public.subcontracts where id = p_id;
  -- coalesce: my_sub_id() is null for anyone who isn't a sub, and null must mean no.
  if not found or not coalesce(public.is_staff() or (c.sub_id = public.my_sub_id() and c.sent_at is not null), false) then
    return null;
  end if;
  d := coalesce(c.signed_doc, public.build_subcontract_doc(c));
  return jsonb_build_object('doc', d, 'seen', md5(d::text));
end;
$$;

create function public.owner_contract_doc(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c public.owner_contracts;
  d jsonb;
begin
  select * into c from public.owner_contracts where id = p_id;
  if not found or not coalesce(public.is_staff() or (c.sent_at is not null and exists (
       select 1 from public.projects p where p.id = c.project_id and p.client_id is not null and p.client_id = public.my_client_id())), false) then
    return null;
  end if;
  d := coalesce(c.signed_doc, public.build_owner_contract_doc(c));
  return jsonb_build_object('doc', d, 'seen', md5(d::text));
end;
$$;
revoke execute on function public.subcontract_doc(uuid) from public, anon;
revoke execute on function public.owner_contract_doc(uuid) from public, anon;
grant execute on function public.subcontract_doc(uuid) to authenticated;
grant execute on function public.owner_contract_doc(uuid) to authenticated;

-- Save the page the moment a signature lands, however it lands.
create function public.subcontract_freeze() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.signed_at is null and new.signed_at is not null then
    new.signed_doc := public.build_subcontract_doc(new);
    -- The retainage they signed for, even if the company setting changes later.
    new.retainage_pct := (new.signed_doc ->> 'retainage_pct')::numeric;
  end if;
  return new;
end;
$$;
create trigger subcontracts_freeze before update on public.subcontracts
  for each row execute function public.subcontract_freeze();

create function public.owner_contract_freeze() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.signed_at is null and new.signed_at is not null then
    new.signed_doc := public.build_owner_contract_doc(new);
  end if;
  return new;
end;
$$;
create trigger owner_contracts_freeze before update on public.owner_contracts
  for each row execute function public.owner_contract_freeze();

-- Contracts signed before today: save them as they read now, and say so.
update public.subcontracts c
   set signed_doc = public.build_subcontract_doc(c) || jsonb_build_object('saved_later', now()) where signed_at is not null;
update public.owner_contracts c
   set signed_doc = public.build_owner_contract_doc(c) || jsonb_build_object('saved_later', now()) where signed_at is not null;

-- ---------------------------------------------------------------------------
-- 2. Locks. These run as the caller: the app's own functions (change orders,
--    signing) may still do their part, a direct edit may not.
-- ---------------------------------------------------------------------------
create or replace function public.subcontract_signed_lock() returns trigger
language plpgsql set search_path = public as $$
declare
  v_direct boolean := current_user in ('authenticated', 'anon');
  v_ours text[] := array['company_signed_name', 'company_signed_title', 'company_signed_at', 'company_signed_ip', 'company_signed_user_agent'];
begin
  if old.signed_at is not null then
    if new.title is distinct from old.title
       or new.scope_of_work is distinct from old.scope_of_work
       or new.start_date is distinct from old.start_date
       or new.finish_date is distinct from old.finish_date
       or new.special_terms is distinct from old.special_terms
       or new.terms is distinct from old.terms
       or new.sub_id is distinct from old.sub_id then
      raise exception 'This contract is signed, so its wording is locked. Use a change order for changes.';
    end if;
    if v_direct then
      if new.amount is distinct from old.amount then
        raise exception 'This contract is signed, so its price is locked. Use a change order to change it.';
      end if;
      if new.retainage_pct > old.retainage_pct then
        raise exception 'This contract is signed, so its retainage can''t go up.';
      end if;
      -- Everything else stays put too, except which budget line it counts against.
      if to_jsonb(new) - v_ours - 'budget_line_id' - 'retainage_pct' is distinct from to_jsonb(old) - v_ours - 'budget_line_id' - 'retainage_pct' then
        raise exception 'This contract is signed, so it is locked.';
      end if;
      if old.company_signed_at is not null and exists (
           select 1 from unnest(v_ours) k where to_jsonb(new) -> k is distinct from to_jsonb(old) -> k) then
        raise exception 'Both signatures on this contract are locked.';
      end if;
    end if;
  elsif v_direct then
    if new.signed_at is not null then
      -- Staff recording a paper copy. Only the portal can make a portal signature.
      new.signed_how := 'paper';
      new.signed_ip := null;
      new.signed_user_agent := null;
    elsif new.company_signed_at is not distinct from old.company_signed_at and (
         new.title is distinct from old.title or new.amount is distinct from old.amount
      or new.scope_of_work is distinct from old.scope_of_work or new.start_date is distinct from old.start_date
      or new.finish_date is distinct from old.finish_date or new.special_terms is distinct from old.special_terms
      or new.terms is distinct from old.terms or new.retainage_pct is distinct from old.retainage_pct) then
      -- Our signature was on the old wording.
      new.company_signed_name := null; new.company_signed_title := null; new.company_signed_at := null;
      new.company_signed_ip := null; new.company_signed_user_agent := null;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.owner_contract_lock() returns trigger
language plpgsql set search_path = public as $$
declare
  v_ours text[] := array['company_signed_name', 'company_signed_title', 'company_signed_at', 'company_signed_ip', 'company_signed_user_agent'];
  v_text text[] := array['kind', 'amount', 'fee_percent', 'scope_of_work', 'exclusions', 'payment_terms', 'start_date', 'finish_date', 'special_terms', 'terms'];
begin
  if old.signed_at is not null then
    if to_jsonb(new) - v_ours - 'updated_at' - 'signed_doc' is distinct from to_jsonb(old) - v_ours - 'updated_at' - 'signed_doc'
       or (old.signed_doc is not null and new.signed_doc is distinct from old.signed_doc)
       or (old.company_signed_at is not null and exists (
             select 1 from unnest(v_ours) k where to_jsonb(new) -> k is distinct from to_jsonb(old) -> k)) then
      raise exception 'This contract is signed, so it is locked. Use a change order for changes.';
    end if;
  elsif new.signed_at is null and new.company_signed_at is not distinct from old.company_signed_at
        and exists (select 1 from unnest(v_text) k where to_jsonb(new) -> k is distinct from to_jsonb(old) -> k) then
    new.company_signed_name := null; new.company_signed_title := null; new.company_signed_at := null;
    new.company_signed_ip := null; new.company_signed_user_agent := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- The owner's own test sub and test client (test_logins) don't make real papers.
create function public.is_test_record(p_kind text, p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.test_logins where kind = p_kind and record_id = p_id)
$$;
revoke execute on function public.is_test_record(text, uuid) from public, anon, authenticated;

create function public.signed_contract_keep() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- When the whole job is being deleted its row is already gone, and
  -- projects_keep_signed below has checked every signed paper on it.
  if old.signed_at is not null
     and exists (select 1 from public.projects where id = old.project_id)
     and not (tg_table_name = 'subcontracts' and public.is_test_record('sub', (to_jsonb(old) ->> 'sub_id')::uuid)) then
    raise exception 'A signed contract can''t be deleted. It''s your record of the deal.';
  end if;
  return old;
end;
$$;
create trigger subcontracts_keep before delete on public.subcontracts
  for each row execute function public.signed_contract_keep();
create trigger owner_contracts_keep before delete on public.owner_contracts
  for each row execute function public.signed_contract_keep();

-- The scan of a signed paper contract is the contract.
create function public.contract_scan_keep() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.projects where id = old.project_id)
     and (exists (select 1 from public.subcontracts where id = old.subcontract_id and signed_at is not null)
          or exists (select 1 from public.owner_contracts where id = old.owner_contract_id and signed_at is not null)) then
    raise exception 'This is a signed contract, so the file stays. You can add another one.';
  end if;
  return old;
end;
$$;
create trigger documents_contract_scan_keep before delete on public.documents
  for each row when (old.subcontract_id is not null or old.owner_contract_id is not null)
  execute function public.contract_scan_keep();

-- Signed papers on a job, counted by kind: stops a delete, and says why.
-- Papers from the owner's own test sub or test client don't count. Internal.
create function public.count_signed_papers(p_project uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_test_client boolean := (select public.is_test_record('client', client_id) from public.projects where id = p_project);
  v_contracts int;
  v_changes int;
  v_waivers int;
begin
  select (select count(*) from public.subcontracts where project_id = p_project and signed_at is not null and not public.is_test_record('sub', sub_id))
       + (select count(*) from public.owner_contracts where project_id = p_project and signed_at is not null and not coalesce(v_test_client, false))
    into v_contracts;
  select count(*) into v_changes
    from public.change_orders co left join public.subcontracts c on c.id = co.subcontract_id
   where co.project_id = p_project and co.status = 'approved'
     and ((not co.approved_in_house and not coalesce(v_test_client, false))
          or (co.sub_agreed_at is not null and not public.is_test_record('sub', c.sub_id)));
  select (select count(*) from public.lien_waivers where project_id = p_project and not public.is_test_record('sub', sub_id))
       + (select count(*) from public.documents d join public.sub_invoices i on i.id = d.sub_invoice_id
           where d.project_id = p_project and d.doc_kind = 'waiver' and not public.is_test_record('sub', i.sub_id)) into v_waivers;
  return nullif(concat_ws(', ',
    case when v_contracts > 0 then v_contracts || case when v_contracts = 1 then ' contract' else ' contracts' end end,
    case when v_changes > 0 then v_changes || case when v_changes = 1 then ' change order' else ' change orders' end end,
    case when v_waivers > 0 then v_waivers || case when v_waivers = 1 then ' lien waiver' else ' lien waivers' end end), '');
end;
$$;
revoke execute on function public.count_signed_papers(uuid) from public, anon, authenticated;

create function public.job_signed_papers(p_project uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when public.is_staff() then public.count_signed_papers(p_project) end
$$;
revoke execute on function public.job_signed_papers(uuid) from public, anon;
grant execute on function public.job_signed_papers(uuid) to authenticated;

create function public.project_keep_signed() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v text := public.count_signed_papers(old.id);
begin
  if v is not null then
    raise exception 'This job has signed papers (%), so it can''t be deleted. Set its status to Done or Dropped to take it off your list.', v;
  end if;
  return old;
end;
$$;
create trigger projects_keep_signed before delete on public.projects
  for each row execute function public.project_keep_signed();

-- ---------------------------------------------------------------------------
-- 3. Signing
-- ---------------------------------------------------------------------------
drop function public.sign_subcontract(uuid, text);
create function public.sign_subcontract(
  p_id uuid, p_name text, p_title text default null, p_seen text default null, p_ip text default null, p_user_agent text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  c public.subcontracts;
begin
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;
  select * into c from public.subcontracts
   where id = p_id and sub_id = public.my_sub_id() and signed_at is null and sent_at is not null for update;
  if not found then
    raise exception 'This contract is already signed, or isn''t yours.';
  end if;
  if p_seen is not null and p_seen <> md5(public.build_subcontract_doc(c)::text) then
    raise exception 'This contract changed while you had it open. Please read the new version, then sign.';
  end if;
  update public.subcontracts
     set signed_at = now(), signed_name = trim(p_name), signed_title = nullif(trim(p_title), ''), signed_how = 'portal',
         signed_ip = left(p_ip, 100), signed_user_agent = left(p_user_agent, 400)
   where id = p_id;
end;
$$;
revoke execute on function public.sign_subcontract(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.sign_subcontract(uuid, text, text, text, text, text) to authenticated;

drop function public.sign_owner_contract(uuid, text, text, text);
create function public.sign_owner_contract(
  p_id uuid, p_name text, p_ip text, p_user_agent text, p_title text default null, p_seen text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_c public.owner_contracts;
  v_p public.projects;
  v_staff boolean := public.is_staff();
  v_cos numeric;
begin
  select * into v_c from public.owner_contracts where id = p_id for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  select * into v_p from public.projects where id = v_c.project_id;
  if not v_staff and not (v_c.sent_at is not null and v_p.client_id is not null and v_p.client_id = public.my_client_id()) then
    raise exception 'Contract not found';
  end if;
  if v_c.signed_at is not null then
    raise exception 'This contract is already signed.';
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;
  if p_seen is not null and p_seen <> md5(public.build_owner_contract_doc(v_c)::text) then
    raise exception 'This contract changed while you had it open. Please read the new version, then sign.';
  end if;

  update public.owner_contracts
     set signed_at = now(), signed_name = trim(p_name), signed_title = nullif(trim(p_title), ''),
         signed_how = case when v_staff then 'paper' else 'portal' end,
         signed_ip = case when v_staff then null else left(p_ip, 100) end,
         signed_user_agent = case when v_staff then null else left(p_user_agent, 400) end,
         sent_at = coalesce(sent_at, now())
   where id = p_id;

  select coalesce(sum(price_change), 0) into v_cos
    from public.change_orders where project_id = v_c.project_id and status = 'approved';
  update public.projects
     set contract_price = case when v_c.amount > 0 then v_c.amount + v_cos else contract_price end,
         contract_type = case when v_c.kind = 'cost_plus' then 'cost_plus'::public.contract_type else 'fixed_price'::public.contract_type end,
         start_date = coalesce(start_date, v_c.start_date),
         target_date = coalesce(target_date, v_c.finish_date),
         status = case when status in ('lead', 'bidding') then 'signed'::public.project_status else status end
   where id = v_c.project_id;
end;
$$;
revoke execute on function public.sign_owner_contract(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.sign_owner_contract(uuid, text, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. A change staff start on a signed subcontract waits for the sub's OK
-- ---------------------------------------------------------------------------
-- While it waits it's a draft change order, so the job's owner never sees it
-- and no money moves.
alter table public.change_orders
  add column sub_asked_at timestamptz,
  add column sub_agreed_at timestamptz,
  add column sub_agreed_name text,
  add column sub_agreed_how text check (sub_agreed_how in ('portal', 'outside')),
  add column sub_agreed_ip text,
  add column sub_agreed_user_agent text,
  -- The sub's part of a change order that was approved without them.
  add column from_change_order_id uuid references public.change_orders(id) on delete set null;
create index change_orders_from_idx on public.change_orders (from_change_order_id);

-- The money part of approving, shared by both ways in. Internal.
create function public.apply_change_order(p_id uuid, p_name text, p_in_house boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
  v_line uuid;
begin
  select * into v_co from public.change_orders where id = p_id for update;
  -- Budget: add to the chosen line, or start a new line.
  v_line := v_co.budget_line_id;
  if v_line is null and (v_co.cost_change <> 0 or v_co.price_change <> 0) then
    insert into public.budget_lines (project_id, name, category, budgeted_cost, price, source, sort)
    values (v_co.project_id, coalesce(nullif(trim(v_co.new_category), ''), v_co.title),
            coalesce(nullif(trim(v_co.new_category), ''), v_co.title), 0, 0, 'manual', 900)
    returning id into v_line;
  end if;
  if v_line is not null then
    update public.budget_lines
      set budgeted_cost = budgeted_cost + v_co.cost_change,
          price = price + v_co.price_change,
          committed_cost = committed_cost + v_co.sub_change
      where id = v_line;
  end if;
  if v_co.subcontract_id is not null and v_co.sub_change <> 0 then
    update public.subcontracts set amount = amount + v_co.sub_change where id = v_co.subcontract_id;
  end if;
  update public.projects
    set contract_price = coalesce(contract_price, 0) + v_co.price_change
    where id = v_co.project_id and (v_co.price_change <> 0 or contract_price is not null);
  update public.change_orders
    set status = 'approved', approved_at = now(), approved_by_name = trim(p_name),
        approved_in_house = p_in_house, budget_line_id = v_line
    where id = p_id;
end;
$$;
revoke execute on function public.apply_change_order(uuid, text, boolean) from public, anon, authenticated;

create or replace function public.approve_change_order(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
  v_project public.projects;
  v_staff boolean := public.is_staff();
  v_c public.subcontracts;
begin
  select * into v_co from public.change_orders where id = p_id for update;
  if not found then
    raise exception 'Change order not found';
  end if;
  select * into v_project from public.projects where id = v_co.project_id;
  if not v_staff and not (v_co.status = 'sent' and v_project.client_id is not null
                          and v_project.client_id = public.my_client_id()) then
    raise exception 'Change order not found';
  end if;
  if v_co.status not in ('draft', 'sent') then
    raise exception 'This change order is already %.', v_co.status;
  end if;
  if v_co.sub_asked_at is not null and v_co.sub_agreed_at is null then
    raise exception 'The sub hasn''t agreed to this change yet. It counts once they do.';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Type your name to approve.';
  end if;
  if v_co.subcontract_id is not null and v_co.sub_change <> 0 and v_co.sub_agreed_at is null then
    select * into v_c from public.subcontracts where id = v_co.subcontract_id for update;
  end if;
  if v_c.signed_at is null then
    perform public.apply_change_order(p_id, p_name, v_staff);
    return;
  end if;

  -- The sub signed their contract, so their price moves only when they agree.
  if v_staff then
    perform public.check_sub_change(v_c.id, v_co.sub_change);
  end if;
  if v_staff and v_co.price_change = 0 and v_co.sent_at is null then
    -- Nothing here for a client: the whole change waits for the sub.
    update public.change_orders set status = 'draft', sub_asked_at = now() where id = p_id;
    return;
  end if;
  -- The client's part counts now. The sub's part becomes its own change to agree to.
  update public.change_orders set subcontract_id = null, sub_change = 0 where id = p_id;
  perform public.apply_change_order(p_id, p_name, v_staff);
  insert into public.change_orders (project_id, title, description, subcontract_id, sub_change, budget_line_id, sub_asked_at, from_change_order_id)
  select project_id, title, description, v_c.id, v_co.sub_change, coalesce(budget_line_id, v_c.budget_line_id), now(), id
    from public.change_orders where id = p_id;
end;
$$;

-- The sub said no to their part (or it was taken back): ask again, maybe at a
-- new price. The first change order already put its cost in the budget, so only
-- the difference is added when they agree.
create function public.ask_sub_again(p_id uuid, p_amount numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
  v_amount numeric := round(p_amount, 2);
  v_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Change not found';
  end if;
  select * into v_co from public.change_orders where id = p_id and from_change_order_id is not null for update;
  if not found then
    raise exception 'Change not found';
  end if;
  -- One ask at a time for the same change order.
  perform 1 from public.change_orders where id = v_co.from_change_order_id for update;
  if v_co.status not in ('declined', 'void') or exists (
       select 1 from public.change_orders where from_change_order_id = v_co.from_change_order_id and number > v_co.number) then
    raise exception 'The sub was already asked again, or already agreed.';
  end if;
  if v_amount is null or v_amount = 0 then
    raise exception 'Enter the amount. Use a minus sign for a credit, like -500.';
  end if;
  perform public.check_sub_change(v_co.subcontract_id, v_amount);
  insert into public.change_orders (project_id, title, description, subcontract_id, sub_change, cost_change, budget_line_id, sub_asked_at, from_change_order_id)
  values (v_co.project_id, v_co.title, v_co.description, v_co.subcontract_id, v_amount,
          v_co.cost_change + v_amount - v_co.sub_change, v_co.budget_line_id, now(), v_co.from_change_order_id)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.ask_sub_again(uuid, numeric) from public, anon;
grant execute on function public.ask_sub_again(uuid, numeric) to authenticated;

-- Extra work the sub asked for themselves: they already said yes by asking, so
-- it counts once staff approve. Same as before, without asking them again.
create or replace function public.add_sub_extra(p_subcontract_id uuid, p_amount numeric, p_reason text, p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_who text;
  v_co uuid;
begin
  if not public.is_staff() then
    raise exception 'Contract not found';
  end if;
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  select coalesce(nullif(trim(full_name), ''), email) into v_who from public.profiles where id = auth.uid();
  insert into public.change_orders (project_id, title, description, subcontract_id, sub_change, cost_change, budget_line_id)
  values (v_c.project_id, trim(p_reason), p_note, v_c.id, p_amount,
          -- The budget follows the sub's price when the contract has a budget line.
          case when v_c.budget_line_id is null then 0 else p_amount end, v_c.budget_line_id)
  returning id into v_co;
  perform public.apply_change_order(v_co, coalesce(v_who, 'Office') || ' (sub extra work)', true);
  return v_co;
end;
$$;

-- Staff ask the sub. The amount and wording are fixed from here: to change
-- them, take it back and start a new one.
create function public.ask_sub_change(p_subcontract_id uuid, p_title text, p_note text, p_amount numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
  v_amount numeric := round(p_amount, 2);
  v_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Contract not found';
  end if;
  select * into v_c from public.subcontracts where id = p_subcontract_id for update;
  if not found then
    raise exception 'Contract not found';
  end if;
  if v_c.signed_at is null then
    raise exception 'The sub hasn''t signed this contract yet, so change the contract itself.';
  end if;
  if nullif(trim(p_title), '') is null then
    raise exception 'Say what the change is for.';
  end if;
  if v_amount is null or v_amount = 0 then
    raise exception 'Enter the amount. Use a minus sign for a credit, like -500.';
  end if;
  perform public.check_sub_change(v_c.id, v_amount);
  insert into public.change_orders (project_id, title, description, subcontract_id, sub_change, cost_change, budget_line_id, sub_asked_at)
  values (v_c.project_id, trim(p_title), nullif(trim(p_note), ''), v_c.id, v_amount,
          case when v_c.budget_line_id is null then 0 else v_amount end, v_c.budget_line_id, now())
  returning id into v_id;
  return v_id;
end;
$$;

-- A credit can't take a contract below zero, or below what's already billed. Internal.
create function public.check_sub_change(p_subcontract_id uuid, p_amount numeric) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  v_amount numeric;
  v_billed numeric;
begin
  if p_amount >= 0 then
    return;
  end if;
  select amount into v_amount from public.subcontracts where id = p_subcontract_id;
  if v_amount + p_amount <= 0 then
    raise exception 'That credit is more than the whole contract.';
  end if;
  select coalesce(sum(amount - case when status = 'submitted' then extra_amount else 0 end), 0) into v_billed
    from public.sub_invoices where subcontract_id = p_subcontract_id and status <> 'rejected' and not is_retainage_release;
  if v_amount + p_amount < v_billed then
    raise exception '% is already billed, so the contract can''t go below that.', to_char(v_billed, 'FM$999,999,990.00');
  end if;
end;
$$;
revoke execute on function public.check_sub_change(uuid, numeric) from public, anon, authenticated;

create function public.answer_sub_change(p_id uuid, p_agree boolean, p_name text, p_note text default null, p_ip text default null, p_user_agent text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
begin
  select co.* into v_co from public.change_orders co join public.subcontracts c on c.id = co.subcontract_id
   where co.id = p_id and co.sub_asked_at is not null and c.sub_id = public.my_sub_id() for update of co;
  if not found then
    raise exception 'Change not found';
  end if;
  if v_co.status <> 'draft' then
    raise exception 'This change was already answered or taken back.';
  end if;
  if p_agree is null then
    raise exception 'Agree or say no.';
  end if;
  if not p_agree then
    if nullif(trim(p_note), '') is null then
      raise exception 'Say why, so it can be worked out.';
    end if;
    update public.change_orders set status = 'declined', decline_reason = trim(p_note) where id = p_id;
    return;
  end if;
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to agree.';
  end if;
  perform 1 from public.subcontracts where id = v_co.subcontract_id for update;
  perform public.check_sub_change(v_co.subcontract_id, v_co.sub_change);
  update public.change_orders
     set sub_agreed_at = now(), sub_agreed_name = trim(p_name), sub_agreed_how = 'portal',
         sub_agreed_ip = left(p_ip, 100), sub_agreed_user_agent = left(p_user_agent, 400)
   where id = p_id;
  perform public.apply_change_order(p_id, trim(p_name) || ' (sub)', true);
end;
$$;

-- Staff: the sub agreed by text or on paper, or staff take the change back.
create function public.close_sub_change(p_id uuid, p_agreed_name text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_co public.change_orders;
begin
  select * into v_co from public.change_orders where id = p_id and sub_asked_at is not null for update;
  if not found or not public.is_staff() then
    raise exception 'Change not found';
  end if;
  if v_co.status <> 'draft' then
    raise exception 'This change was already answered.';
  end if;
  if nullif(trim(p_agreed_name), '') is null then
    update public.change_orders set status = 'void' where id = p_id;
    return;
  end if;
  perform 1 from public.subcontracts where id = v_co.subcontract_id for update;
  perform public.check_sub_change(v_co.subcontract_id, v_co.sub_change);
  update public.change_orders set sub_agreed_at = now(), sub_agreed_name = trim(p_agreed_name), sub_agreed_how = 'outside' where id = p_id;
  perform public.apply_change_order(p_id, trim(p_agreed_name) || ' (sub)', true);
end;
$$;

-- Changes waiting on this sub, without anything about our budget or the client.
create function public.sub_changes_to_answer()
returns table (id uuid, subcontract_id uuid, project_id uuid, number int, title text, description text, sub_change numeric, asked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select co.id, co.subcontract_id, co.project_id, co.number, co.title, co.description, co.sub_change, co.sub_asked_at
    from public.change_orders co join public.subcontracts c on c.id = co.subcontract_id
   where public.my_sub_id() is not null and c.sub_id = public.my_sub_id() and co.sub_asked_at is not null and co.status = 'draft'
   order by co.sub_asked_at
$$;
revoke execute on function public.ask_sub_change(uuid, text, text, numeric) from public, anon;
revoke execute on function public.answer_sub_change(uuid, boolean, text, text, text, text) from public, anon;
revoke execute on function public.close_sub_change(uuid, text) from public, anon;
revoke execute on function public.sub_changes_to_answer() from public, anon;
grant execute on function public.ask_sub_change(uuid, text, text, numeric) to authenticated;
grant execute on function public.answer_sub_change(uuid, boolean, text, text, text, text) to authenticated;
grant execute on function public.close_sub_change(uuid, text) to authenticated;
grant execute on function public.sub_changes_to_answer() to authenticated;

-- What the sub read is what they agree to: once asked, only the answer can change it.
create function public.asked_change_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.sub_asked_at is not null and current_user in ('authenticated', 'anon') then
    raise exception 'The sub was asked to agree to this change, so it can''t be edited. Take it back on the contract page and start a new one.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger change_orders_asked_lock before update or delete on public.change_orders
  for each row execute function public.asked_change_lock();

-- ---------------------------------------------------------------------------
-- 5. A sub's legal name and contractor registration, asked once
-- ---------------------------------------------------------------------------
create function public.sub_set_registration(p_legal_name text, p_license_no text, p_not_needed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.my_sub_id() is null then
    raise exception 'Sub not found';
  end if;
  update public.subs
     set legal_name = coalesce(nullif(trim(p_legal_name), ''), legal_name),
         license_no = case when coalesce(p_not_needed, false) then null else coalesce(nullif(trim(p_license_no), ''), license_no) end,
         license_not_needed = coalesce(p_not_needed, false) and nullif(trim(p_license_no), '') is null
   where id = public.my_sub_id();
end;
$$;
revoke execute on function public.sub_set_registration(text, text, boolean) from public, anon;
grant execute on function public.sub_set_registration(text, text, boolean) to authenticated;
