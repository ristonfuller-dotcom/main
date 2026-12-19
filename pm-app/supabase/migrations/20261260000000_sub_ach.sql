-- Paying subs by direct deposit (ACH) through QuickBooks Bill Pay.
--
-- The app never holds bank numbers. A sub picks "direct deposit" in their
-- portal; the owner then uses QuickBooks' "Ask for payment info" so the sub
-- types their bank details into Intuit's own secure form. Payments go out
-- from QuickBooks (standard ACH is free there) and come back here as paid.

alter table public.subs
  add column pay_method text check (pay_method in ('check', 'ach')),
  -- Where QuickBooks should send its secure bank-details form.
  add column pay_email text,
  -- none: not set up. asked: sub wants ACH, owner still has to send the
  -- QuickBooks request. invited: request sent, waiting on the sub.
  -- ready: bank details are in QuickBooks.
  add column ach_status text not null default 'none' check (ach_status in ('none', 'asked', 'invited', 'ready')),
  add column ach_updated_at timestamptz,
  add column ach_waiting_item_id uuid references public.waiting_items(id) on delete set null;

alter table public.sub_invoices
  add column paid_method text check (paid_method in ('check', 'ach'));

-- Close the owner's "send the QuickBooks request" item, if one is open.
create function public.close_ach_waiting_item(p_sub_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.waiting_items w set done_at = now(), done_by_name = 'Job Manager'
    from public.subs s
   where s.id = p_sub_id and w.id = s.ach_waiting_item_id and w.done_at is null;
end $$;
revoke execute on function public.close_ach_waiting_item(uuid) from public, anon, authenticated;

-- A sub picks how they want to be paid.
create function public.sub_set_pay_method(p_method text, p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_sub public.subs;
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_owner uuid;
  v_item uuid;
begin
  if public.my_sub_id() is null then
    raise exception 'Only a sub can do this.';
  end if;
  if p_method not in ('check', 'ach') then
    raise exception 'Pick direct deposit or check.';
  end if;
  select * into v_sub from public.subs where id = public.my_sub_id() for update;
  v_email := coalesce(v_email, v_sub.email);
  if p_method = 'ach' and (v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Enter the email where QuickBooks should send your bank form.';
  end if;

  if p_method = 'check' then
    perform public.close_ach_waiting_item(v_sub.id);
    update public.subs set pay_method = 'check', pay_email = coalesce(v_email, pay_email), ach_updated_at = now()
     where id = v_sub.id;
    return;
  end if;

  -- Direct deposit. Already set up (or already asked) with the same email: nothing new to do.
  if v_sub.pay_method = 'ach' and v_sub.ach_status in ('asked', 'invited', 'ready') and v_sub.pay_email is not distinct from v_email then
    return;
  end if;

  -- The owner's to-do: send QuickBooks' bank-details request. Shows on the
  -- Waiting on list and Today, with the usual reminder emails.
  select id into v_owner from public.profiles where role = 'owner' limit 1;
  perform public.close_ach_waiting_item(v_sub.id);
  insert into public.waiting_items (title, details, owner_id, waiting_for, contact, due_date)
  values (
    'Send QuickBooks bank form to ' || v_sub.name,
    v_sub.name || ' wants to be paid by direct deposit (ACH). In QuickBooks: Expenses > Vendors > ' || v_sub.name ||
      ' > Ask for payment info, and send it to ' || v_email || '. They type their bank details into Intuit''s secure form; ' ||
      'Job Manager never sees them. Then open the sub in Job Manager and tap "I sent the QuickBooks request".',
    v_owner,
    v_sub.name || ' (sub)',
    v_email,
    (now() at time zone 'America/Anchorage')::date + 2
  )
  returning id into v_item;

  update public.subs
     set pay_method = 'ach', pay_email = v_email, ach_status = 'asked', ach_updated_at = now(), ach_waiting_item_id = v_item
   where id = v_sub.id;
end $$;
revoke execute on function public.sub_set_pay_method(text, text) from public, anon;
grant execute on function public.sub_set_pay_method(text, text) to authenticated;

-- A sub tells us they finished QuickBooks' bank form.
create function public.sub_bank_added() returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.my_sub_id() is null then
    raise exception 'Only a sub can do this.';
  end if;
  perform public.close_ach_waiting_item(public.my_sub_id());
  update public.subs set ach_status = 'ready', ach_updated_at = now()
   where id = public.my_sub_id() and pay_method = 'ach';
end $$;
revoke execute on function public.sub_bank_added() from public, anon;
grant execute on function public.sub_bank_added() to authenticated;

-- Staff move the direct-deposit setup along (request sent, bank on file, back to checks).
create function public.staff_set_ach_status(p_sub_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Sub not found';
  end if;
  if p_status not in ('none', 'asked', 'invited', 'ready') then
    raise exception 'Unknown status';
  end if;
  if p_status in ('invited', 'ready', 'none') then
    perform public.close_ach_waiting_item(p_sub_id);
  end if;
  update public.subs
     set ach_status = p_status,
         pay_method = case when p_status = 'none' then 'check' else 'ach' end,
         ach_updated_at = now()
   where id = p_sub_id;
end $$;
revoke execute on function public.staff_set_ach_status(uuid, text) from public, anon;
grant execute on function public.staff_set_ach_status(uuid, text) to authenticated;
