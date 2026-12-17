-- Let an Owner delete a whole job even when it has a signed estimate
-- (for test jobs and mistakes). The signed estimate stays locked on its own:
-- it can only go away together with its job.
create or replace function public.guard_signed_estimate() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and old.status = 'signed'
     and not exists (select 1 from public.projects where id = old.project_id) then
    -- The job itself is being deleted (cascade), so the estimate goes with it.
    return old;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.status = 'signed' then
    raise exception 'This estimate is signed and locked. Use a change order instead.';
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function public.guard_signed_estimate_lines() returns trigger
language plpgsql as $$
declare
  v_status public.estimate_status;
  v_project uuid;
begin
  select status, project_id into v_status, v_project from public.estimates
    where id = coalesce(new.estimate_id, old.estimate_id);
  -- v_status is null while the whole estimate is being deleted (cascade)
  if tg_op = 'DELETE' and v_status = 'signed'
     and not exists (select 1 from public.projects where id = v_project) then
    return old;
  end if;
  if v_status = 'signed' then
    raise exception 'This estimate is signed and locked. Use a change order instead.';
  end if;
  if tg_op = 'UPDATE' and new.estimate_id <> old.estimate_id then
    raise exception 'Lines cannot move between estimates';
  end if;
  return coalesce(new, old);
end;
$$;
