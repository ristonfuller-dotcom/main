-- Plan changes go to every bidder.
--   1. Each package that's out for bids remembers what bidders were last told
--      (what's included, due date, checklist, plan files). Comparing that with
--      the package as it is now shows what changed, however it was changed.
--   2. The office sends one notice per change. Every bidder gets it, and we
--      record when each one opened it.
--   3. A bid remembers which notice it was priced on, so a price from before a
--      change is never compared with the others by mistake.

alter table public.scopes
  add column bid_told jsonb,
  -- Number of the latest notice, and of the latest one that can move a price
  -- (a new due date alone doesn't).
  add column change_no int not null default 0,
  add column reprice_no int not null default 0;

alter table public.sub_bids
  add column change_no int not null default 0,
  -- The sub looked at a change and kept their price.
  add column confirmed_at timestamptz;

create table public.scope_changes (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references public.scopes(id) on delete cascade,
  change_no int not null,
  -- [{kind, text, doc_id?}]
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) > 0),
  note text,
  reprice boolean not null,
  sent_at timestamptz not null default now(),
  sent_by uuid references public.profiles(id) on delete set null,
  unique (scope_id, change_no)
);
create table public.scope_change_receipts (
  change_id uuid not null references public.scope_changes(id) on delete cascade,
  sub_id uuid not null references public.subs(id) on delete cascade,
  seen_at timestamptz,
  primary key (change_id, sub_id)
);
create index scope_change_receipts_sub_idx on public.scope_change_receipts (sub_id);

alter table public.scope_changes enable row level security;
alter table public.scope_change_receipts enable row level security;
-- Read-only through the API: the functions below do every write.
create policy scope_change_receipts_staff on public.scope_change_receipts for select to authenticated using (public.is_staff());
create policy scope_change_receipts_sub on public.scope_change_receipts for select to authenticated using (sub_id = public.my_sub_id());
create policy scope_changes_staff on public.scope_changes for select to authenticated using (public.is_staff());
create policy scope_changes_sub on public.scope_changes for select to authenticated
  using (public.sub_invited_to_scope(scope_id) and exists (
    select 1 from public.scope_change_receipts r where r.change_id = scope_changes.id and r.sub_id = public.my_sub_id()));
revoke all on public.scope_changes, public.scope_change_receipts from anon, authenticated;
grant select on public.scope_changes, public.scope_change_receipts to authenticated;

-- ---------------------------------------------------------------------------
-- What bidders can see on a package right now
-- ---------------------------------------------------------------------------
create function public.bid_snapshot(p_scope_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'description', coalesce(s.description, ''),
    'bid_due', s.bid_due,
    'items', coalesce((select jsonb_agg(jsonb_build_object('label', i.label, 'alt', i.is_alternate) order by i.sort, i.label)
                         from public.scope_items i where i.scope_id = s.id), '[]'::jsonb),
    'files', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.file_name, 'job', d.scope_id is null) order by d.created_at, d.id)
                         from public.documents d
                        where d.doc_kind = 'bid_doc' and d.project_id = s.project_id
                          and (d.scope_id = s.id or d.scope_id is null)), '[]'::jsonb))
    from public.scopes s where s.id = p_scope_id;
$$;
revoke execute on function public.bid_snapshot(uuid) from public, anon, authenticated;

-- Every package out for bids on a job, as it is now.
create function public.bid_snapshots(p_project_id uuid) returns table (scope_id uuid, snapshot jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Not allowed';
  end if;
  return query select s.id, public.bid_snapshot(s.id) from public.scopes s
    where s.project_id = p_project_id and s.status = 'bidding';
end;
$$;
revoke execute on function public.bid_snapshots(uuid) from public, anon;
grant execute on function public.bid_snapshots(uuid) to authenticated;

-- Packages already out start from today: nothing is pending.
update public.scopes set bid_told = public.bid_snapshot(id) where status = 'bidding';

-- Going out for the first time, bidders are told what's there. A package that
-- was pulled back and sent again keeps the old record, so the edits show.
-- (Fires before scopes_stamp_invites, which stamps sent_at.)
create function public.remember_bid_told() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'bidding' and (tg_op = 'INSERT' or old.status is distinct from 'bidding')
     and (new.bid_told is null or not exists (select 1 from public.scope_invites where scope_id = new.id and sent_at is not null)) then
    update public.scopes set bid_told = public.bid_snapshot(new.id) where id = new.id;
  end if;
  return new;
end;
$$;
create trigger scopes_bid_told after insert or update of status on public.scopes
  for each row execute function public.remember_bid_told();

-- The first sub invited to a package already out hears about it as it is now.
create function public.remember_bid_told_on_invite() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.scope_invites where scope_id = new.scope_id) then
    update public.scopes set bid_told = public.bid_snapshot(new.scope_id) where id = new.scope_id and status = 'bidding';
  end if;
  return new;
end;
$$;
create trigger scope_invites_bid_told before insert on public.scope_invites
  for each row execute function public.remember_bid_told_on_invite();

-- ---------------------------------------------------------------------------
-- Send a notice, or decide it isn't worth one
-- ---------------------------------------------------------------------------
-- p_told is the snapshot the notice was written from, so an edit made in the
-- meantime still shows as not told. p_expected stops a second press.
create function public.send_bid_change(p_scope_id uuid, p_expected int, p_told jsonb, p_items jsonb, p_reprice boolean, p_note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_scope public.scopes;
  v_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Package not found';
  end if;
  select * into v_scope from public.scopes where id = p_scope_id for update;
  if not found then
    raise exception 'Package not found';
  end if;
  if v_scope.status <> 'bidding' then
    raise exception 'This package isn''t out for bids.';
  end if;
  if v_scope.change_no is distinct from p_expected then
    raise exception 'That change was already sent.';
  end if;
  insert into public.scope_changes (scope_id, change_no, items, note, reprice, sent_by)
  values (p_scope_id, v_scope.change_no + 1, p_items, nullif(trim(p_note), ''), p_reprice, auth.uid())
  returning id into v_id;
  -- Everyone still in it: invited and didn't say no, or has a price in.
  insert into public.scope_change_receipts (change_id, sub_id)
  select v_id, i.sub_id from public.scope_invites i
   where i.scope_id = p_scope_id
     and (i.response is distinct from 'wont_bid'
          or exists (select 1 from public.sub_bids b where b.scope_id = i.scope_id and b.sub_id = i.sub_id and b.status = 'submitted'));
  if not found then
    raise exception 'Nobody is bidding this package, so there is nobody to tell.';
  end if;
  update public.scopes
     set bid_told = p_told, change_no = v_scope.change_no + 1,
         reprice_no = case when p_reprice then v_scope.change_no + 1 else reprice_no end
   where id = p_scope_id;
  return v_id;
end;
$$;
revoke execute on function public.send_bid_change(uuid, int, jsonb, jsonb, boolean, text) from public, anon;
grant execute on function public.send_bid_change(uuid, int, jsonb, jsonb, boolean, text) to authenticated;

create function public.skip_bid_change(p_scope_id uuid, p_told jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Package not found';
  end if;
  update public.scopes set bid_told = p_told where id = p_scope_id and status = 'bidding';
end;
$$;
revoke execute on function public.skip_bid_change(uuid, jsonb) from public, anon;
grant execute on function public.skip_bid_change(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- The sub's side
-- ---------------------------------------------------------------------------
-- Opening the package also marks its changes as seen.
create or replace function public.sub_open_scope(p_scope_id uuid) returns void
language sql security definer set search_path = public as $$
  update public.scope_invites set viewed_at = coalesce(viewed_at, now())
   where scope_id = p_scope_id and sub_id = public.my_sub_id();
  update public.scope_change_receipts r set seen_at = now()
    from public.scope_changes c, public.scopes s
   where c.id = r.change_id and c.scope_id = p_scope_id and s.id = c.scope_id and s.status <> 'draft'
     and r.sub_id = public.my_sub_id() and r.seen_at is null
     and public.sub_invited_to_scope(p_scope_id);
$$;

-- A price is sent on the plans the sub had on screen: p_change_no is the
-- latest notice that page showed. Left out, it counts as before any change.
drop function public.submit_bid(uuid, numeric, text, text);
create function public.submit_bid(p_scope_id uuid, p_amount numeric, p_notes text, p_exclusions text, p_change_no int default 0) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_sub uuid := public.my_sub_id();
  v_scope public.scopes;
  v_id uuid;
  v_no int;
begin
  if v_sub is null or not exists (select 1 from public.scope_invites where scope_id = p_scope_id and sub_id = v_sub) then
    raise exception 'Scope not found';
  end if;
  -- Share lock: a notice going out at the same moment waits its turn.
  select * into v_scope from public.scopes where id = p_scope_id for share;
  if v_scope.status <> 'bidding' then
    raise exception 'This package is no longer taking bids.';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Enter your price.';
  end if;
  v_no := greatest(0, least(coalesce(p_change_no, 0), v_scope.change_no));
  insert into public.sub_bids (scope_id, sub_id, amount, notes, exclusions, status, submitted_at, change_no)
  values (p_scope_id, v_sub, round(p_amount, 2), nullif(trim(p_notes), ''), nullif(trim(p_exclusions), ''), 'submitted', now(), v_no)
  on conflict (scope_id, sub_id) do update
    set amount = excluded.amount, notes = excluded.notes, exclusions = excluded.exclusions, status = 'submitted', submitted_at = now(),
        change_no = excluded.change_no, confirmed_at = null
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.submit_bid(uuid, numeric, text, text, int) from public, anon;
grant execute on function public.submit_bid(uuid, numeric, text, text, int) to authenticated;

-- "My price stays the same", after looking at the change.
create function public.confirm_bid(p_scope_id uuid, p_change_no int) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_scope public.scopes;
  v_bid public.sub_bids;
begin
  if not public.sub_invited_to_scope(p_scope_id) then
    raise exception 'Bid not found';
  end if;
  select * into v_scope from public.scopes where id = p_scope_id for share;
  select * into v_bid from public.sub_bids where scope_id = p_scope_id and sub_id = public.my_sub_id() for update;
  if v_bid.id is null then
    raise exception 'Bid not found';
  end if;
  if v_scope.status <> 'bidding' or v_bid.status <> 'submitted' then
    raise exception 'This package is no longer taking bids.';
  end if;
  if coalesce(p_change_no, 0) < v_scope.reprice_no then
    raise exception 'There is a newer change. Look it over first, then keep or change your price.';
  end if;
  if exists (select 1 from public.scope_items i where i.scope_id = p_scope_id
               and not exists (select 1 from public.bid_item_answers a where a.bid_id = v_bid.id and a.item_id = i.id)) then
    raise exception 'The checklist has new items. Answer them below, then press Update my bid.';
  end if;
  update public.sub_bids set change_no = least(p_change_no, v_scope.change_no), confirmed_at = now() where id = v_bid.id;
end;
$$;
revoke execute on function public.confirm_bid(uuid, int) from public, anon;
grant execute on function public.confirm_bid(uuid, int) to authenticated;
