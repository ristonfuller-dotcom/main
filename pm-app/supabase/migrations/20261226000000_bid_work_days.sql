-- "How long will your work take?" A sub can say how many days their work
-- takes when they bid. It shows beside the price when comparing bids, and on
-- award it sets the length of that trade's task on the job schedule.
alter table public.sub_bids add column work_days int check (work_days between 1 and 999);

-- The sub sets it on their own bid, while the package is still taking bids.
-- Blank (null) clears it.
create function public.set_bid_work_days(p_bid_id uuid, p_days int) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_bid public.sub_bids;
begin
  select * into v_bid from public.sub_bids where id = p_bid_id;
  if not found or v_bid.sub_id is distinct from public.my_sub_id() then
    raise exception 'Bid not found';
  end if;
  if (select status from public.scopes where id = v_bid.scope_id) <> 'bidding' then
    raise exception 'This package is no longer taking bids.';
  end if;
  if p_days is not null and (p_days < 1 or p_days > 999) then
    raise exception 'Enter how many days, from 1 to 999.';
  end if;
  update public.sub_bids set work_days = p_days where id = p_bid_id;
end;
$$;
revoke execute on function public.set_bid_work_days(uuid, int) from public, anon;
grant execute on function public.set_bid_work_days(uuid, int) to authenticated;

create or replace function public.award_bid(p_bid_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_bid public.sub_bids;
  v_scope public.scopes;
  v_line uuid;
  v_name text;
  v_id uuid;
  v_task public.schedule_tasks;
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
  -- How long the sub said the work takes sets the length of their schedule
  -- task: the job's task with this name (theirs first), or a new one from today.
  if v_bid.work_days is not null then
    select * into v_task from public.schedule_tasks
      where project_id = v_scope.project_id
        and lower(trim(name)) in (lower(trim(v_scope.title)), lower(v_name))
      order by (sub_id = v_bid.sub_id) desc nulls last, (sub_id is null) desc, sort
      limit 1;
    if found then
      update public.schedule_tasks
        set end_date = start_date + v_bid.work_days - 1, sub_id = v_bid.sub_id
        where id = v_task.id;
    else
      insert into public.schedule_tasks (project_id, sub_id, name, start_date, end_date, sort)
      values (v_scope.project_id, v_bid.sub_id, v_scope.title, current_date, current_date + v_bid.work_days - 1,
              coalesce((select max(sort) + 1 from public.schedule_tasks where project_id = v_scope.project_id), 0));
    end if;
  end if;
  return v_id;
end;
$$;
