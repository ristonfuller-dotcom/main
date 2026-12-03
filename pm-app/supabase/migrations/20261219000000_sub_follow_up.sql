-- Sub follow-up: the app chases subs so Riston doesn't have to.
--   1. Emails to subs, with a log of every one (sent, or not sent and why).
--   2. Bid invite tracking: sent, opened, will bid, won't bid, bid in.
--   3. A scope checklist on every package: subs mark each item in, out, or priced.
--   4. Signed subcontracts: the sub signs in the portal before they can invoice.
--   5. A pay checklist on each bill: it can't be marked paid until it's all green.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table public.company_settings
  add column email_subs boolean not null default true,
  add column require_signed_contract boolean not null default true,
  add column require_pay_waivers boolean not null default true,
  add column subcontract_terms text not null default
'1. The Subcontractor does the work described above, per the plans and specs, for the price above. Anything not listed as excluded is included.
2. Extra work is paid only with a change order signed by both of us before the work is done.
3. The Subcontractor keeps current liability insurance, workers comp (unless they have no employees) and a W-9 on file. Invoices are not paid while any of these is missing or expired.
4. Each invoice comes with a conditional lien waiver for that amount. Each payment is followed by an unconditional lien waiver for the amount paid. The next payment waits until the last unconditional waiver is in.
5. The Subcontractor follows the job schedule, keeps the site clean, follows code and safety rules, and pulls their own trade permits and inspections unless excluded above.
6. The Subcontractor warrants their work for one year from completion and comes back to fix defects at no charge.';

-- ---------------------------------------------------------------------------
-- 1. Email log
-- ---------------------------------------------------------------------------
create table public.email_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null,
  to_email text not null,
  subject text not null,
  body text not null,
  status text not null check (status in ('sent', 'not_sent', 'failed')),
  detail text,
  dedupe_key text unique,
  sub_id uuid references public.subs(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null
);
create index email_log_created_idx on public.email_log (created_at desc);
create index email_log_sub_idx on public.email_log (sub_id);
alter table public.email_log enable row level security;
create policy email_log_staff on public.email_log for select to authenticated using (public.is_staff());

-- ---------------------------------------------------------------------------
-- 2. Bid invite tracking
-- ---------------------------------------------------------------------------
alter table public.scope_invites
  add column sent_at timestamptz,
  add column viewed_at timestamptz,
  add column response text check (response in ('will_bid', 'wont_bid')),
  add column responded_at timestamptz,
  add column response_note text;

-- Packages already out for bids count as sent.
update public.scope_invites i set sent_at = i.invited_at
  from public.scopes s where s.id = i.scope_id and s.status <> 'draft';

-- An invite counts as sent once the sub can see it (the package is out).
create function public.stamp_invite_sent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.sent_at is null and exists (select 1 from public.scopes where id = new.scope_id and status = 'bidding') then
    new.sent_at := now();
  end if;
  return new;
end;
$$;
create trigger scope_invites_sent before insert on public.scope_invites
  for each row execute function public.stamp_invite_sent();

create function public.stamp_invites_on_send() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'bidding' and old.status is distinct from 'bidding' then
    update public.scope_invites set sent_at = now() where scope_id = new.id and sent_at is null;
  end if;
  return new;
end;
$$;
create trigger scopes_stamp_invites after update of status on public.scopes
  for each row execute function public.stamp_invites_on_send();

-- The sub opened the package.
create function public.sub_open_scope(p_scope_id uuid) returns void
language sql security definer set search_path = public as $$
  update public.scope_invites set viewed_at = coalesce(viewed_at, now())
   where scope_id = p_scope_id and sub_id = public.my_sub_id();
$$;

-- The sub says they will or won't bid.
create function public.sub_bid_intent(p_scope_id uuid, p_response text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_response not in ('will_bid', 'wont_bid') then
    raise exception 'Pick will bid or won''t bid.';
  end if;
  update public.scope_invites
     set response = p_response, responded_at = now(), response_note = nullif(trim(p_note), ''),
         viewed_at = coalesce(viewed_at, now())
   where scope_id = p_scope_id and sub_id = public.my_sub_id()
     and exists (select 1 from public.scopes where id = p_scope_id and status = 'bidding');
  if not found then
    raise exception 'This package is no longer taking bids.';
  end if;
end;
$$;
revoke execute on function public.sub_open_scope(uuid) from public, anon;
revoke execute on function public.sub_bid_intent(uuid, text, text) from public, anon;
grant execute on function public.sub_open_scope(uuid) to authenticated;
grant execute on function public.sub_bid_intent(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Scope checklist
-- ---------------------------------------------------------------------------
create table public.scope_items (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references public.scopes(id) on delete cascade,
  label text not null check (length(trim(label)) > 0),
  is_alternate boolean not null default false,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index scope_items_scope_idx on public.scope_items (scope_id, sort);

create table public.bid_item_answers (
  bid_id uuid not null references public.sub_bids(id) on delete cascade,
  item_id uuid not null references public.scope_items(id) on delete cascade,
  answer text not null check (answer in ('in', 'out', 'price')),
  amount numeric(12,2) check (amount is null or amount >= 0),
  note text,
  primary key (bid_id, item_id),
  check (answer <> 'price' or amount is not null)
);
create index bid_item_answers_item_idx on public.bid_item_answers (item_id);

alter table public.scope_items enable row level security;
alter table public.bid_item_answers enable row level security;
create policy scope_items_staff on public.scope_items for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy scope_items_sub on public.scope_items for select to authenticated
  using (public.sub_invited_to_scope(scope_id));
create policy bid_item_answers_staff on public.bid_item_answers for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy bid_item_answers_sub on public.bid_item_answers for select to authenticated
  using (exists (select 1 from public.sub_bids b where b.id = bid_item_answers.bid_id and b.sub_id = public.my_sub_id()));

-- A sub answers every checklist item with their bid. p_answers is a list of
-- {item_id, answer: in|out|price, amount, note}.
create function public.submit_bid_answers(p_bid_id uuid, p_answers jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_bid public.sub_bids;
  v_missing int;
  a jsonb;
begin
  select * into v_bid from public.sub_bids where id = p_bid_id;
  if not found or v_bid.sub_id is distinct from public.my_sub_id() then
    raise exception 'Bid not found';
  end if;
  if (select status from public.scopes where id = v_bid.scope_id) <> 'bidding' then
    raise exception 'This package is no longer taking bids.';
  end if;
  delete from public.bid_item_answers where bid_id = p_bid_id;
  for a in select * from jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) loop
    if not exists (select 1 from public.scope_items where id = (a->>'item_id')::uuid and scope_id = v_bid.scope_id) then
      raise exception 'Unknown checklist item.';
    end if;
    if a->>'answer' = 'price' and nullif(a->>'amount', '') is null then
      raise exception 'Enter a price for every item you marked "separate price".';
    end if;
    insert into public.bid_item_answers (bid_id, item_id, answer, amount, note)
    values (p_bid_id, (a->>'item_id')::uuid, a->>'answer',
            case when a->>'answer' = 'price' then round((a->>'amount')::numeric, 2) end,
            nullif(trim(a->>'note'), ''));
  end loop;
  select count(*) into v_missing from public.scope_items i
   where i.scope_id = v_bid.scope_id
     and not exists (select 1 from public.bid_item_answers x where x.bid_id = p_bid_id and x.item_id = i.id);
  if v_missing > 0 then
    raise exception 'Answer every checklist item (% left).', v_missing;
  end if;
end;
$$;
revoke execute on function public.submit_bid_answers(uuid, jsonb) from public, anon;
grant execute on function public.submit_bid_answers(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Signed subcontracts
-- ---------------------------------------------------------------------------
alter table public.subcontracts
  add column sign_required boolean not null default true,
  add column terms text,
  add column signed_at timestamptz,
  add column signed_name text,
  add column signed_how text check (signed_how in ('portal', 'paper'));
-- Contracts made before e-signing existed don't need a signature in the app.
update public.subcontracts set sign_required = false;

-- Every new contract keeps a copy of today's terms, so later edits don't change it.
create function public.subcontract_terms_copy() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.terms is null then
    new.terms := (select subcontract_terms from public.company_settings limit 1);
  end if;
  return new;
end;
$$;
create trigger subcontracts_terms before insert on public.subcontracts
  for each row execute function public.subcontract_terms_copy();

create function public.sign_subcontract(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;
  update public.subcontracts
     set signed_at = now(), signed_name = trim(p_name), signed_how = 'portal'
   where id = p_id and sub_id = public.my_sub_id() and signed_at is null;
  if not found then
    raise exception 'This contract is already signed, or isn''t yours.';
  end if;
end;
$$;
revoke execute on function public.sign_subcontract(uuid, text) from public, anon;
grant execute on function public.sign_subcontract(uuid, text) to authenticated;

-- A sub can't invoice a contract they haven't signed.
create function public.sub_invoice_needs_signature() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_c public.subcontracts;
begin
  if public.is_staff() or new.is_retainage_release then
    return new;
  end if;
  select * into v_c from public.subcontracts where id = new.subcontract_id;
  if coalesce((select require_signed_contract from public.company_settings limit 1), true)
     and v_c.sign_required and v_c.signed_at is null then
    raise exception 'Please sign your contract for "%" first. Open it under My work and sign at the bottom.', v_c.title;
  end if;
  return new;
end;
$$;
create trigger sub_invoices_signature before insert on public.sub_invoices
  for each row execute function public.sub_invoice_needs_signature();

-- ---------------------------------------------------------------------------
-- 5. Pay checklist
-- ---------------------------------------------------------------------------
-- What still stands between this bill and being paid. Empty means ready.
create function public.sub_invoice_pay_blockers(p_invoice_id uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  v_inv public.sub_invoices;
  v_c public.subcontracts;
  v_set public.company_settings;
  v_out text[] := '{}';
  v_missing text[];
  v_prev text;
begin
  select * into v_inv from public.sub_invoices where id = p_invoice_id;
  if not found or not public.is_staff() then
    return array['Invoice not found'];
  end if;
  select * into v_c from public.subcontracts where id = v_inv.subcontract_id;
  select * into v_set from public.company_settings limit 1;
  if v_inv.status = 'submitted' then
    v_out := v_out || 'Approve it first'::text;
  end if;
  if coalesce(v_set.require_signed_contract, true) and v_c.sign_required and v_c.signed_at is null then
    v_out := v_out || 'Subcontract not signed'::text;
  end if;
  if coalesce(v_set.require_paperwork, true) then
    v_missing := public.sub_paperwork_missing(v_inv.sub_id);
    if coalesce(array_length(v_missing, 1), 0) > 0 then
      v_out := v_out || ('Paperwork: ' || array_to_string(v_missing, '; '));
    end if;
  end if;
  if coalesce(v_set.require_pay_waivers, true) and not v_inv.is_retainage_release then
    if v_inv.waiver_status = 'none'
       and not exists (select 1 from public.documents where sub_invoice_id = v_inv.id and doc_kind = 'waiver') then
      v_out := v_out || 'Lien waiver for this invoice'::text;
    end if;
    select string_agg(coalesce('#' || p.invoice_no, to_char(p.paid_date, 'Mon DD')), ', ') into v_prev
      from public.sub_invoices p
     where p.subcontract_id = v_inv.subcontract_id and p.id <> v_inv.id
       and p.status = 'paid' and p.waiver_status <> 'unconditional';
    if v_prev is not null then
      v_out := v_out || ('Unconditional waiver for the last payment (' || v_prev || ')');
    end if;
  end if;
  return v_out;
end;
$$;
revoke execute on function public.sub_invoice_pay_blockers(uuid) from public, anon;
grant execute on function public.sub_invoice_pay_blockers(uuid) to authenticated;

-- The rule holds no matter which button is pressed.
create function public.sub_invoice_pay_gate() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_block text[];
  v_sub text;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    v_block := array_remove(public.sub_invoice_pay_blockers(new.id), 'Approve it first');
    if coalesce(array_length(v_block, 1), 0) > 0 then
      select name into v_sub from public.subs where id = new.sub_id;
      raise exception 'Not ready to pay % invoice %: %.', v_sub, coalesce(new.invoice_no, ''), array_to_string(v_block, '; ');
    end if;
  end if;
  return new;
end;
$$;
create trigger sub_invoices_pay_gate before update of status on public.sub_invoices
  for each row execute function public.sub_invoice_pay_gate();

-- A sub sends a lien waiver for one of their own invoices (the file goes in
-- documents; this records which kind it is).
create function public.sub_set_waiver(p_invoice_id uuid, p_kind text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_kind not in ('conditional', 'unconditional') then
    raise exception 'Pick conditional or unconditional.';
  end if;
  update public.sub_invoices set waiver_status = p_kind
   where id = p_invoice_id and sub_id = public.my_sub_id() and status <> 'rejected';
  if not found then
    raise exception 'Invoice not found';
  end if;
end;
$$;
revoke execute on function public.sub_set_waiver(uuid, text) from public, anon;
grant execute on function public.sub_set_waiver(uuid, text) to authenticated;
