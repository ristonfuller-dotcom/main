-- Change orders on a sub's contract, readable by that sub.
-- Subs can't read change_orders directly (it carries client prices), so this
-- returns only what the sub needs: number, what it's for, their amount, when.
create or replace function public.sub_contract_changes(p_contract uuid)
returns table (number int, title text, description text, sub_change numeric, approved_at timestamptz)
language sql stable security definer set search_path = public as $$
  select co.number, co.title, co.description, co.sub_change, co.approved_at
  from public.change_orders co
  join public.subcontracts c on c.id = co.subcontract_id
  where co.subcontract_id = p_contract
    and co.status = 'approved'
    and co.sub_change <> 0
    and (public.is_staff() or c.sub_id = public.my_sub_id())
  order by co.approved_at, co.number;
$$;
revoke all on function public.sub_contract_changes(uuid) from public;
grant execute on function public.sub_contract_changes(uuid) to authenticated;
