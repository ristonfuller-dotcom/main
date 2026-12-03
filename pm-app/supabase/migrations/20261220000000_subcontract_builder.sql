-- Subcontract builder and the sub's live schedule.
--   1. A subcontract gets its own scope of work, start and finish dates and
--      special conditions. It starts as a draft that only staff see; staff fill
--      it in, then send it to the sub to sign. Once signed, its wording is locked
--      (the price can still move by change order).
--   2. sub_schedule(): the schedule of every job a sub is on, read-only, with
--      their own tasks marked.

-- ---------------------------------------------------------------------------
-- 1. Subcontract builder
-- ---------------------------------------------------------------------------
alter table public.subcontracts
  add column scope_of_work text,
  add column start_date date,
  add column finish_date date,
  add column special_terms text,
  add column sent_at timestamptz,
  add constraint subcontracts_dates_check check (finish_date is null or start_date is null or finish_date >= start_date);

-- Contracts made before today were already in the sub's portal.
update public.subcontracts set sent_at = created_at;

-- A sub sees a contract only once it is sent.
drop policy subcontracts_sub on public.subcontracts;
create policy subcontracts_sub on public.subcontracts for select to authenticated
  using (sub_id = public.my_sub_id() and sent_at is not null);

-- Jobs a sub is on: invited to a sent package, a sent contract, or a task on the schedule.
create or replace function public.sub_projects()
returns table (id uuid, name text, address text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.address from public.projects p
  where public.my_sub_id() is not null
    and (exists (select 1 from public.scopes s join public.scope_invites i on i.scope_id = s.id
                 where s.project_id = p.id and i.sub_id = public.my_sub_id() and s.status <> 'draft')
         or exists (select 1 from public.subcontracts c
                    where c.project_id = p.id and c.sub_id = public.my_sub_id() and c.sent_at is not null)
         or exists (select 1 from public.schedule_tasks t where t.project_id = p.id and t.sub_id = public.my_sub_id()))
$$;

-- Signing needs a sent contract.
create or replace function public.sign_subcontract(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if nullif(trim(p_name), '') is null then
    raise exception 'Type your full name to sign.';
  end if;
  update public.subcontracts
     set signed_at = now(), signed_name = trim(p_name), signed_how = 'portal'
   where id = p_id and sub_id = public.my_sub_id() and signed_at is null and sent_at is not null;
  if not found then
    raise exception 'This contract is already signed, or isn''t yours.';
  end if;
end;
$$;

-- Once signed, the wording stays as signed. Price changes go through change orders.
create function public.subcontract_signed_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.signed_at is not null and (
       new.title is distinct from old.title
    or new.scope_of_work is distinct from old.scope_of_work
    or new.start_date is distinct from old.start_date
    or new.finish_date is distinct from old.finish_date
    or new.special_terms is distinct from old.special_terms
    or new.terms is distinct from old.terms
    or new.sub_id is distinct from old.sub_id) then
    raise exception 'This contract is signed, so its wording is locked. Use a change order for changes.';
  end if;
  return new;
end;
$$;
create trigger subcontracts_signed_lock before update on public.subcontracts
  for each row execute function public.subcontract_signed_lock();

-- ---------------------------------------------------------------------------
-- 2. The sub's live schedule
-- ---------------------------------------------------------------------------
-- Every task on each job the sub has a sent contract or a task on. Other
-- trades show by trade only (no company names, no notes). "mine" marks theirs.
create function public.sub_schedule()
returns table (
  project_id uuid, project_name text, project_address text,
  task_id uuid, name text, start_date date, end_date date,
  status public.task_status, percent_complete int, trade text, mine boolean, sort int
)
language sql stable security definer set search_path = public as $$
  with me as (select public.my_sub_id() as sub_id),
  jobs as (
    select c.project_id from public.subcontracts c, me
      where c.sub_id = me.sub_id and c.sent_at is not null
    union
    select t.project_id from public.schedule_tasks t, me where t.sub_id = me.sub_id
  )
  select p.id, p.name, p.address,
         t.id, t.name, t.start_date, t.end_date,
         t.status, t.percent_complete,
         case when t.sub_id = me.sub_id then null else s.trade end,
         coalesce(t.sub_id = me.sub_id, false), t.sort
    from me
    join jobs j on true
    join public.projects p on p.id = j.project_id
    join public.schedule_tasks t on t.project_id = p.id
    left join public.subs s on s.id = t.sub_id
   where me.sub_id is not null
   order by p.name, t.start_date, t.sort
$$;
revoke execute on function public.sub_schedule() from public, anon;
grant execute on function public.sub_schedule() to authenticated;
