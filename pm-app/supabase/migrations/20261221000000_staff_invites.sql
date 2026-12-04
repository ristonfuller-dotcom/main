-- Invite a partner or crew member by email. The owner picks the role up
-- front; when that person signs in for the first time they get it right away
-- instead of waiting as "No access".
create table if not exists public.staff_invites (
  email text primary key check (email = lower(email)),
  role public.user_role not null check (role in ('owner', 'crew')),
  invited_by uuid references public.profiles(id) on delete set null,
  invited_at timestamptz not null default now(),
  accepted_at timestamptz
);
alter table public.staff_invites enable row level security;
create policy staff_invites_owner on public.staff_invites for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

-- New logins: the very first is the owner; then an invite wins; then a
-- matching client, then a matching sub, else pending.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_client uuid;
  v_sub uuid;
  v_role public.user_role;
  v_invite public.user_role;
begin
  select id into v_client from public.clients
    where email is not null and lower(email) = lower(new.email) limit 1;
  select id into v_sub from public.subs
    where email is not null and lower(email) = lower(new.email) limit 1;
  select role into v_invite from public.staff_invites where email = lower(new.email);

  if not exists (select 1 from public.profiles where role = 'owner') then
    v_role := 'owner';
    v_client := null;
    v_sub := null;
  elsif v_invite is not null then
    v_role := v_invite;
    v_client := null;
    v_sub := null;
  elsif v_client is not null then
    v_role := 'client';
    v_sub := null;
  elsif v_sub is not null then
    v_role := 'sub';
  else
    v_role := 'pending';
  end if;

  insert into public.profiles (id, email, role, client_id, sub_id)
  values (new.id, new.email, v_role, v_client, v_sub);
  update public.staff_invites set accepted_at = now()
    where email = lower(new.email) and accepted_at is null;
  return new;
end;
$$;
