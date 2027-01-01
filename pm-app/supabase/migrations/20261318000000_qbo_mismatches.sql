-- Sub bills that don't agree between Job Manager and QuickBooks, as of the last time an
-- owner's visit compared them. Owners only, and never given to the AI tools: it's read
-- from QuickBooks. The key holds the figures, so a finding marked OK comes back if they change.
create table public.qbo_mismatches (
  key text primary key,
  local_id text,
  qbo_id text,
  kind text not null check (kind in ('fix', 'link', 'paid')),
  title text not null,
  problem text not null,
  fix text not null,
  hidden boolean not null default false
);
alter table public.qbo_mismatches enable row level security;
create policy qbo_mismatches_owner on public.qbo_mismatches for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
revoke all on public.qbo_mismatches from anon, authenticated;
grant select, update on public.qbo_mismatches to authenticated;

-- Null = compare again the next time an owner opens Bills or Today.
alter table public.qbo_connection add column bills_checked_at timestamptz;

-- Makes the list match what was just found, all or nothing.
create function public.apply_qbo_mismatches(p_rows jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then
    raise exception 'Only an owner can compare bills with QuickBooks.';
  end if;
  perform 1 from public.qbo_connection for update;
  if not found then
    raise exception 'QuickBooks isn''t connected.';
  end if;
  delete from public.qbo_mismatches m
   where not exists (select 1 from jsonb_array_elements(p_rows) r where r->>'key' = m.key);
  insert into public.qbo_mismatches (key, local_id, qbo_id, kind, title, problem, fix)
  select r->>'key', r->>'local_id', r->>'qbo_id', r->>'kind', r->>'title', r->>'problem', r->>'fix'
    from jsonb_array_elements(p_rows) r
  on conflict (key) do update set
    local_id = excluded.local_id, qbo_id = excluded.qbo_id, kind = excluded.kind,
    title = excluded.title, problem = excluded.problem, fix = excluded.fix;
  update public.qbo_connection set bills_checked_at = now();
end;
$$;
revoke execute on function public.apply_qbo_mismatches(jsonb) from public, anon;
grant execute on function public.apply_qbo_mismatches(jsonb) to authenticated;

-- A bill changed here, so what was found about it is out of date.
create function public.qbo_mismatch_stale() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.qbo_mismatches where local_id = old.id::text and not hidden;
  update public.qbo_connection set bills_checked_at = null where bills_checked_at is not null;
  return null;
end;
$$;
create trigger qbo_mismatch_stale_update after update of status, amount, retainage_held, invoice_no, project_id, sub_id on public.sub_invoices
  for each row when (old.* is distinct from new.*) execute function public.qbo_mismatch_stale();
create trigger qbo_mismatch_stale_delete after delete on public.sub_invoices
  for each row execute function public.qbo_mismatch_stale();
