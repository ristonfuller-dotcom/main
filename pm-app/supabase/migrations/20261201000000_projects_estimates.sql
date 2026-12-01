-- Projects and Estimates modules (Phase 1, steps 1 to 4 of the plan).
--
-- Money flows one way: the price list (catalog) fills estimate lines, a signed
-- estimate sets the project's contract price and creates its budget lines.
-- A signed estimate is locked; later changes go through change orders (Phase 2).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------

create type public.user_role as enum ('owner', 'crew', 'client', 'sub', 'pending');
create type public.project_status as enum ('lead', 'bidding', 'signed', 'active', 'punch_list', 'done', 'lost');
create type public.contract_type as enum ('fixed_price', 'cost_plus');
create type public.estimate_status as enum ('draft', 'sent', 'viewed', 'signed', 'declined');

-- ---------------------------------------------------------------------------
-- Company settings (single row) used on proposals
-- ---------------------------------------------------------------------------

create table public.company_settings (
  id boolean primary key default true check (id),
  name text not null default 'Your Company',
  phone text,
  email text,
  address text,
  license_no text,
  default_markup_pct numeric(6,2) not null default 20,
  default_tax_rate numeric(6,4) not null default 0,
  default_terms text not null default
    'Price is valid for 30 days. Work outside the scope above is handled by a signed change order.',
  updated_at timestamptz not null default now()
);
insert into public.company_settings (id) values (true);

-- ---------------------------------------------------------------------------
-- Clients, contacts, people
-- ---------------------------------------------------------------------------

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text,
  phone text,
  address text,
  notes text,
  created_at timestamptz not null default now()
);
create unique index clients_email_key on public.clients (lower(email)) where email is not null;

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  name text not null,
  title text,
  email text,
  phone text,
  created_at timestamptz not null default now()
);
create index contacts_client_id_idx on public.contacts (client_id);

-- One row per login. Role decides what a person can see.
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  role public.user_role not null default 'pending',
  client_id uuid references public.clients(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------------

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  number serial unique,
  name text not null,
  client_id uuid references public.clients(id) on delete restrict,
  address text,
  status public.project_status not null default 'lead',
  contract_type public.contract_type not null default 'fixed_price',
  tax_rate numeric(6,4) not null default 0 check (tax_rate >= 0 and tax_rate < 1),
  start_date date,
  target_date date,
  contract_price numeric(12,2),
  signed_estimate_id uuid,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_client_id_idx on public.projects (client_id);

-- ---------------------------------------------------------------------------
-- Price list (cost catalog)
-- ---------------------------------------------------------------------------

create table public.cost_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  sort int not null default 0
);

create table public.cost_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  sort int not null default 0
);

create table public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  cost_type_id uuid references public.cost_types(id) on delete set null,
  name text not null,
  description text,
  unit text not null default 'ea',
  unit_cost numeric(12,2) not null default 0 check (unit_cost >= 0),
  markup_pct numeric(6,2) not null default 20,
  taxable boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Estimates
-- ---------------------------------------------------------------------------

create table public.estimates (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  version int not null,
  title text not null default 'Estimate',
  status public.estimate_status not null default 'draft',
  scope text,
  terms text,
  sent_at timestamptz,
  viewed_at timestamptz,
  signed_at timestamptz,
  declined_at timestamptz,
  decline_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, version)
);

alter table public.projects
  add constraint projects_signed_estimate_fk
  foreign key (signed_estimate_id) references public.estimates(id) on delete set null;

create table public.estimate_lines (
  id uuid primary key default gen_random_uuid(),
  estimate_id uuid not null references public.estimates(id) on delete cascade,
  sort int not null default 0,
  group_name text,
  catalog_item_id uuid references public.catalog_items(id) on delete set null,
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  cost_type_id uuid references public.cost_types(id) on delete set null,
  name text not null,
  description text,
  quantity numeric(12,3) not null default 1,
  unit text not null default 'ea',
  unit_cost numeric(12,2) not null default 0 check (unit_cost >= 0),
  markup_pct numeric(6,2) not null default 0,
  taxable boolean not null default false,
  is_optional boolean not null default false,
  is_selected boolean not null default true,
  is_allowance boolean not null default false
);
create index estimate_lines_estimate_id_idx on public.estimate_lines (estimate_id, sort);

create table public.estimate_signatures (
  id uuid primary key default gen_random_uuid(),
  estimate_id uuid not null unique references public.estimates(id) on delete cascade,
  signer_name text not null,
  signer_email text,
  signed_by uuid references auth.users(id) on delete set null,
  signed_in_person boolean not null default false,
  signed_at timestamptz not null default now(),
  ip text,
  user_agent text,
  subtotal numeric(12,2) not null,
  tax numeric(12,2) not null,
  total numeric(12,2) not null,
  snapshot jsonb not null
);

-- ---------------------------------------------------------------------------
-- Budget (created from the signed estimate)
-- ---------------------------------------------------------------------------

create table public.budget_lines (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  estimate_line_id uuid references public.estimate_lines(id) on delete set null,
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  cost_type_id uuid references public.cost_types(id) on delete set null,
  name text not null,
  budgeted_cost numeric(12,2) not null,
  price numeric(12,2) not null,
  is_allowance boolean not null default false,
  created_at timestamptz not null default now()
);
create index budget_lines_project_id_idx on public.budget_lines (project_id);

-- ---------------------------------------------------------------------------
-- Money math. Keep in step with src/lib/estimate-math.ts.
--   line cost  = round(qty * unit_cost, 2)
--   line price = round(cost * (1 + markup/100), 2)
--   included   = not optional, or optional and selected by the client
--   subtotal   = sum(price of included lines)
--   tax        = round(sum(price of included taxable lines) * project tax rate, 2)
-- ---------------------------------------------------------------------------

create function public.line_cost(l public.estimate_lines) returns numeric
language sql immutable as $$
  select round(l.quantity * l.unit_cost, 2)
$$;

create function public.line_price(l public.estimate_lines) returns numeric
language sql immutable as $$
  select round(round(l.quantity * l.unit_cost, 2) * (1 + l.markup_pct / 100), 2)
$$;

create function public.estimate_totals(p_estimate_id uuid)
returns table (cost numeric, subtotal numeric, tax numeric, total numeric)
-- Runs with the caller's rights, so only staff (who can read lines) get numbers.
language sql stable set search_path = public as $$
  with inc as (
    select public.line_cost(l) as c, public.line_price(l) as p, l.taxable
    from public.estimate_lines l
    where l.estimate_id = p_estimate_id and (not l.is_optional or l.is_selected)
  ), rate as (
    select coalesce(max(pr.tax_rate), 0) as tax_rate from public.estimates e join public.projects pr on pr.id = e.project_id
    where e.id = p_estimate_id
  )
  select
    coalesce(sum(c), 0)::numeric(12,2),
    coalesce(sum(p), 0)::numeric(12,2),
    round(coalesce(sum(p) filter (where taxable), 0) * (select tax_rate from rate), 2)::numeric(12,2),
    (coalesce(sum(p), 0)
      + round(coalesce(sum(p) filter (where taxable), 0) * (select tax_rate from rate), 2))::numeric(12,2)
  from inc
$$;

-- ---------------------------------------------------------------------------
-- Role helpers
-- ---------------------------------------------------------------------------

create function public.my_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role in ('owner', 'crew') from public.profiles where id = auth.uid()), false)
$$;

create function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'owner' from public.profiles where id = auth.uid()), false)
$$;

create function public.my_client_id() returns uuid
language sql stable security definer set search_path = public as $$
  select client_id from public.profiles where id = auth.uid() and role = 'client'
$$;

-- ---------------------------------------------------------------------------
-- New logins. The first person to sign in becomes the owner. Anyone whose
-- email matches a client record becomes that client. Everyone else waits as
-- 'pending' until the owner gives them a role.
-- ---------------------------------------------------------------------------

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_client uuid;
  v_role public.user_role;
begin
  select id into v_client from public.clients
    where email is not null and lower(email) = lower(new.email) limit 1;

  if not exists (select 1 from public.profiles where role = 'owner') then
    v_role := 'owner';
    v_client := null;
  elsif v_client is not null then
    v_role := 'client';
  else
    v_role := 'pending';
  end if;

  insert into public.profiles (id, email, role, client_id)
  values (new.id, new.email, v_role, v_client);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- When a client record gets an email that already has a pending login, link it.
create function public.link_client_login() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null then
    update public.profiles
      set role = 'client', client_id = new.id
      where lower(email) = lower(new.email) and role = 'pending';
  end if;
  return new;
end;
$$;

create trigger clients_link_login
  after insert or update of email on public.clients
  for each row execute function public.link_client_login();

-- Only the owner may change roles or client links (people may edit their own name).
-- Runs with the caller's rights: current_user is 'authenticated' for app users,
-- and the function owner when the change comes from a trusted function above.
create function public.guard_profile_update() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.role is distinct from old.role or new.client_id is distinct from old.client_id
      or new.email is distinct from old.email)
     and current_user in ('authenticated', 'anon')
     and not public.is_owner() then
    raise exception 'Only the owner can change roles';
  end if;
  if old.role = 'owner' and new.role <> 'owner'
     and (select count(*) from public.profiles where role = 'owner') = 1 then
    raise exception 'There must be at least one owner';
  end if;
  return new;
end;
$$;

create trigger profiles_guard
  before update on public.profiles
  for each row execute function public.guard_profile_update();

-- ---------------------------------------------------------------------------
-- updated_at + estimate locking
-- ---------------------------------------------------------------------------

create function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger projects_touch before update on public.projects
  for each row execute function public.touch_updated_at();
create trigger catalog_items_touch before update on public.catalog_items
  for each row execute function public.touch_updated_at();
create trigger estimates_touch before update on public.estimates
  for each row execute function public.touch_updated_at();
create trigger company_settings_touch before update on public.company_settings
  for each row execute function public.touch_updated_at();

-- A signed estimate cannot be edited or deleted. The contract lives on it.
create function public.guard_signed_estimate() returns trigger
language plpgsql as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.status = 'signed' then
    raise exception 'This estimate is signed and locked. Use a change order instead.';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger estimates_lock before update or delete on public.estimates
  for each row execute function public.guard_signed_estimate();

create function public.guard_signed_estimate_lines() returns trigger
language plpgsql as $$
declare
  v_status public.estimate_status;
begin
  select status into v_status from public.estimates
    where id = coalesce(new.estimate_id, old.estimate_id);
  -- v_status is null while the whole estimate is being deleted (cascade)
  if v_status = 'signed' then
    raise exception 'This estimate is signed and locked. Use a change order instead.';
  end if;
  if tg_op = 'UPDATE' and new.estimate_id <> old.estimate_id then
    raise exception 'Lines cannot move between estimates';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger estimate_lines_lock before insert or update or delete on public.estimate_lines
  for each row execute function public.guard_signed_estimate_lines();

-- Next version number per project.
create function public.set_estimate_version() returns trigger
language plpgsql as $$
begin
  if new.version is null then
    select coalesce(max(version), 0) + 1 into new.version
      from public.estimates where project_id = new.project_id;
  end if;
  return new;
end;
$$;

create trigger estimates_version before insert on public.estimates
  for each row execute function public.set_estimate_version();

-- ---------------------------------------------------------------------------
-- Client-facing reads: a client sees prices, never your costs or markup.
-- ---------------------------------------------------------------------------

create function public.client_can_see_estimate(p_estimate_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.estimates e
    join public.projects p on p.id = e.project_id
    where e.id = p_estimate_id
      and e.status <> 'draft'
      and p.client_id is not null
      and p.client_id = public.my_client_id()
  )
$$;

create function public.get_client_estimate(p_estimate_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v jsonb;
begin
  if not (public.client_can_see_estimate(p_estimate_id) or public.is_staff()) then
    raise exception 'Estimate not found';
  end if;

  -- First open by the client marks it Viewed.
  if not public.is_staff() then
    update public.estimates set status = 'viewed', viewed_at = now()
      where id = p_estimate_id and status = 'sent';
  end if;

  select jsonb_build_object(
    'id', e.id,
    'title', e.title,
    'version', e.version,
    'status', e.status,
    'scope', e.scope,
    'terms', e.terms,
    'sent_at', e.sent_at,
    'signed_at', e.signed_at,
    'project', jsonb_build_object('id', p.id, 'name', p.name, 'address', p.address, 'tax_rate', p.tax_rate),
    'client', (select jsonb_build_object('name', c.name, 'email', c.email) from public.clients c where c.id = p.client_id),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id,
        'group_name', l.group_name,
        'name', l.name,
        'description', l.description,
        'quantity', l.quantity,
        'unit', l.unit,
        'price', public.line_price(l),
        'taxable', l.taxable,
        'is_optional', l.is_optional,
        'is_selected', l.is_selected,
        'is_allowance', l.is_allowance
      ) order by l.sort, l.id)
      from public.estimate_lines l where l.estimate_id = e.id
    ), '[]'::jsonb),
    'signature', (
      select jsonb_build_object('signer_name', s.signer_name, 'signed_at', s.signed_at,
                                'total', s.total, 'signed_in_person', s.signed_in_person)
      from public.estimate_signatures s where s.estimate_id = e.id
    )
  ) into v
  from public.estimates e join public.projects p on p.id = e.project_id
  where e.id = p_estimate_id;

  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Signing. On signature: optional items chosen by the client are saved, the
-- signature and a snapshot are stored, the estimate locks, the total becomes
-- the project's contract price, and each included line becomes a budget line.
-- ---------------------------------------------------------------------------

create function public.sign_estimate(
  p_estimate_id uuid,
  p_signer_name text,
  p_selected_optional uuid[] default '{}',
  p_ip text default null,
  p_user_agent text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_est public.estimates;
  v_proj public.projects;
  v_staff boolean := public.is_staff();
  v_totals record;
  v_snapshot jsonb;
  v_email text;
begin
  if auth.uid() is null then
    raise exception 'Sign in to sign this estimate';
  end if;
  if coalesce(trim(p_signer_name), '') = '' then
    raise exception 'Type your full name to sign';
  end if;

  select * into v_est from public.estimates where id = p_estimate_id for update;
  if not found or not (v_staff or public.client_can_see_estimate(p_estimate_id)) then
    raise exception 'Estimate not found';
  end if;
  if v_est.status not in ('sent', 'viewed') then
    raise exception 'Only a sent estimate can be signed (this one is %)', v_est.status;
  end if;

  select * into v_proj from public.projects where id = v_est.project_id for update;
  if v_proj.signed_estimate_id is not null then
    raise exception 'This project already has a signed estimate. Use a change order instead.';
  end if;

  -- Save the client's choice of optional items.
  update public.estimate_lines
    set is_selected = (id = any(coalesce(p_selected_optional, '{}')))
    where estimate_id = p_estimate_id and is_optional;

  select * into v_totals from public.estimate_totals(p_estimate_id);

  select jsonb_agg(jsonb_build_object(
      'id', l.id, 'group_name', l.group_name, 'name', l.name, 'description', l.description,
      'quantity', l.quantity, 'unit', l.unit, 'unit_cost', l.unit_cost, 'markup_pct', l.markup_pct,
      'cost', public.line_cost(l), 'price', public.line_price(l), 'taxable', l.taxable,
      'is_optional', l.is_optional, 'is_selected', l.is_selected, 'is_allowance', l.is_allowance)
      order by l.sort, l.id)
    into v_snapshot
    from public.estimate_lines l where l.estimate_id = p_estimate_id;

  select email into v_email from public.profiles where id = auth.uid();

  insert into public.estimate_signatures
    (estimate_id, signer_name, signer_email, signed_by, signed_in_person, ip, user_agent,
     subtotal, tax, total, snapshot)
  values
    (p_estimate_id, trim(p_signer_name), v_email, auth.uid(), v_staff, p_ip, p_user_agent,
     v_totals.subtotal, v_totals.tax, v_totals.total,
     jsonb_build_object('estimate', to_jsonb(v_est), 'project', to_jsonb(v_proj),
                        'lines', coalesce(v_snapshot, '[]'::jsonb)));

  insert into public.budget_lines
    (project_id, estimate_line_id, cost_code_id, cost_type_id, name, budgeted_cost, price, is_allowance)
  select v_est.project_id, l.id, l.cost_code_id, l.cost_type_id, l.name,
         public.line_cost(l), public.line_price(l), l.is_allowance
    from public.estimate_lines l
    where l.estimate_id = p_estimate_id and (not l.is_optional or l.is_selected)
    order by l.sort, l.id;

  update public.projects
    set contract_price = v_totals.total,
        signed_estimate_id = p_estimate_id,
        status = case when status in ('lead', 'bidding') then 'signed'::public.project_status else status end
    where id = v_est.project_id;

  -- Last: after this the lock trigger forbids further changes.
  update public.estimates set status = 'signed', signed_at = now() where id = p_estimate_id;

  return jsonb_build_object('total', v_totals.total, 'subtotal', v_totals.subtotal, 'tax', v_totals.tax);
end;
$$;

create function public.decline_estimate(p_estimate_id uuid, p_reason text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_staff() or public.client_can_see_estimate(p_estimate_id)) then
    raise exception 'Estimate not found';
  end if;
  update public.estimates
    set status = 'declined', declined_at = now(), decline_reason = nullif(trim(p_reason), '')
    where id = p_estimate_id and status in ('sent', 'viewed');
  if not found then
    raise exception 'Only a sent estimate can be declined';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.company_settings enable row level security;
alter table public.clients enable row level security;
alter table public.contacts enable row level security;
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.cost_types enable row level security;
alter table public.cost_codes enable row level security;
alter table public.catalog_items enable row level security;
alter table public.estimates enable row level security;
alter table public.estimate_lines enable row level security;
alter table public.estimate_signatures enable row level security;
alter table public.budget_lines enable row level security;

-- Company name shows on proposals, so any signed-in person can read it.
create policy company_read on public.company_settings for select to authenticated using (true);
create policy company_owner_write on public.company_settings for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_owner()) with check (id = auth.uid() or public.is_owner());

create policy clients_staff on public.clients for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy clients_self on public.clients for select to authenticated
  using (id = public.my_client_id());

create policy contacts_staff on public.contacts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy contacts_self on public.contacts for select to authenticated
  using (client_id = public.my_client_id());

create policy projects_staff on public.projects for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy projects_client on public.projects for select to authenticated
  using (client_id is not null and client_id = public.my_client_id());

create policy cost_types_staff on public.cost_types for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy cost_codes_staff on public.cost_codes for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy catalog_staff on public.catalog_items for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

create policy estimates_staff on public.estimates for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy estimates_client on public.estimates for select to authenticated
  using (public.client_can_see_estimate(id));

-- Lines carry your costs and markup: staff only. Clients read prices through
-- get_client_estimate().
create policy estimate_lines_staff on public.estimate_lines for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

create policy signatures_staff on public.estimate_signatures for select to authenticated
  using (public.is_staff());
create policy signatures_client on public.estimate_signatures for select to authenticated
  using (public.client_can_see_estimate(estimate_id));

create policy budget_staff on public.budget_lines for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- Functions: only signed-in people may call the client-facing ones.
revoke execute on function public.get_client_estimate(uuid) from public, anon;
revoke execute on function public.sign_estimate(uuid, text, uuid[], text, text) from public, anon;
revoke execute on function public.decline_estimate(uuid, text) from public, anon;
revoke execute on function public.estimate_totals(uuid) from public, anon;
grant execute on function public.get_client_estimate(uuid) to authenticated;
grant execute on function public.sign_estimate(uuid, text, uuid[], text, text) to authenticated;
grant execute on function public.decline_estimate(uuid, text) to authenticated;
grant execute on function public.estimate_totals(uuid) to authenticated;
