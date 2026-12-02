-- Bid packages: the center of how jobs get priced. Each package is one trade's
-- scope of work. Plans and specs go on the job (every invited sub sees them)
-- or on one package. Subs send a price, a breakdown, and their own PDF.
-- Awarding a bid builds the job budget by trade, no estimate needed.

alter table public.scopes add column trade text;

alter table public.documents add column scope_id uuid references public.scopes(id) on delete cascade;
alter table public.documents add column sub_bid_id uuid references public.sub_bids(id) on delete cascade;
create index documents_scope_idx on public.documents (scope_id);
create index documents_bid_idx on public.documents (sub_bid_id);
alter table public.documents drop constraint documents_doc_kind_check;
alter table public.documents add constraint documents_doc_kind_check
  check (doc_kind in ('file', 'invoice', 'waiver', 'insurance', 'w9', 'photo', 'bid_doc', 'bid'));

alter table public.sub_bids add column exclusions text;

alter table public.budget_lines drop constraint budget_lines_source_check;
alter table public.budget_lines add constraint budget_lines_source_check
  check (source in ('estimate', 'manual', 'import', 'bid'));

-- Is this sub invited to a package on this job that is out for bids (or awarded)?
create function public.sub_invited_to_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.scope_invites i join public.scopes s on s.id = i.scope_id
    where i.sub_id = public.my_sub_id() and s.project_id = p_project_id and s.status <> 'draft');
$$;
create function public.sub_invited_to_scope(p_scope_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.scope_invites i join public.scopes s on s.id = i.scope_id
    where i.sub_id = public.my_sub_id() and s.id = p_scope_id and s.status <> 'draft');
$$;

-- Invited subs read the plans: job-wide ones, and their own packages'.
create policy documents_sub_bid_docs on public.documents for select to authenticated
  using (doc_kind = 'bid_doc' and project_id is not null and (
    (scope_id is null and public.sub_invited_to_project(project_id))
    or (scope_id is not null and public.sub_invited_to_scope(scope_id))));

-- A sub attaches their own bid PDF and sees only their own.
create policy documents_sub_own_bid_read on public.documents for select to authenticated
  using (doc_kind = 'bid' and exists (
    select 1 from public.sub_bids b where b.id = documents.sub_bid_id and b.sub_id = public.my_sub_id()));
create policy documents_sub_own_bid_add on public.documents for insert to authenticated
  with check (uploaded_by = auth.uid() and doc_kind = 'bid' and cost_entry_id is null and sub_invoice_id is null
    and exists (select 1 from public.sub_bids b join public.scopes s on s.id = b.scope_id
                where b.id = documents.sub_bid_id and b.sub_id = public.my_sub_id()
                  and s.project_id = documents.project_id and s.status = 'bidding'));

-- Subs send exclusions with their price.
create or replace function public.submit_bid(p_scope_id uuid, p_amount numeric, p_notes text default null) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return public.submit_bid(p_scope_id, p_amount, p_notes, null);
end;
$$;
create function public.submit_bid(p_scope_id uuid, p_amount numeric, p_notes text, p_exclusions text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_sub uuid := public.my_sub_id();
  v_status public.scope_status;
  v_id uuid;
begin
  if v_sub is null or not exists (select 1 from public.scope_invites where scope_id = p_scope_id and sub_id = v_sub) then
    raise exception 'Scope not found';
  end if;
  select status into v_status from public.scopes where id = p_scope_id;
  if v_status <> 'bidding' then
    raise exception 'This package is no longer taking bids.';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Enter your price.';
  end if;
  insert into public.sub_bids (scope_id, sub_id, amount, notes, exclusions, status, submitted_at)
  values (p_scope_id, v_sub, round(p_amount, 2), nullif(trim(p_notes), ''), nullif(trim(p_exclusions), ''), 'submitted', now())
  on conflict (scope_id, sub_id) do update
    set amount = excluded.amount, notes = excluded.notes, exclusions = excluded.exclusions, status = 'submitted', submitted_at = now()
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.submit_bid(uuid, numeric, text, text) from public, anon;
grant execute on function public.submit_bid(uuid, numeric, text, text) to authenticated;

-- Award: the bid becomes the sub's contract and the job's budget for that trade.
-- Uses the package's budget line, else the job's line for that trade, else adds one.
create or replace function public.award_bid(p_bid_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_bid public.sub_bids;
  v_scope public.scopes;
  v_line uuid;
  v_name text;
  v_id uuid;
begin
  if not public.is_staff() then
    raise exception 'Bid not found';
  end if;
  select * into v_bid from public.sub_bids where id = p_bid_id;
  if not found then
    raise exception 'Bid not found';
  end if;
  select * into v_scope from public.scopes where id = v_bid.scope_id for update;
  if v_scope.status = 'awarded' or v_scope.status = 'closed' then
    raise exception 'This package was already awarded.';
  end if;
  v_name := coalesce(nullif(trim(v_scope.trade), ''), v_scope.title);
  v_line := v_scope.budget_line_id;
  if v_line is null then
    select id into v_line from public.budget_lines
      where project_id = v_scope.project_id and lower(coalesce(category, name)) = lower(v_name)
      order by sort limit 1;
  end if;
  if v_line is null then
    insert into public.budget_lines (project_id, name, category, budgeted_cost, committed_cost, price, source, sort)
    values (v_scope.project_id, v_name, v_name, 0, 0, 0, 'bid',
            coalesce((select max(sort) + 1 from public.budget_lines where project_id = v_scope.project_id), 0))
    returning id into v_line;
  end if;
  update public.scopes set status = 'awarded', budget_line_id = v_line where id = v_scope.id;
  update public.sub_bids set status = 'awarded' where id = p_bid_id;
  update public.sub_bids set status = 'not_selected' where scope_id = v_scope.id and id <> p_bid_id and status = 'submitted';
  insert into public.subcontracts (project_id, scope_id, sub_id, budget_line_id, title, amount)
  values (v_scope.project_id, v_scope.id, v_bid.sub_id, v_line, v_scope.title, v_bid.amount)
  returning id into v_id;
  -- Committed goes up by the award. A line with no budget yet takes the award as its budget.
  update public.budget_lines
    set committed_cost = committed_cost + v_bid.amount,
        budgeted_cost = case when budgeted_cost = 0 then committed_cost + v_bid.amount else budgeted_cost end
    where id = v_line;
  return v_id;
end;
$$;
