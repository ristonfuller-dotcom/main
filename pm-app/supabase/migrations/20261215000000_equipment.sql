-- Company equipment and supplies: spider boxes, temp power pedestals, heaters,
-- fencing, trailers. Each item is in the yard or on one job, with a history of
-- moves. Staff only. Hand tools are not tracked.

create table public.equipment (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text,
  tag text,                 -- our ID number painted or stickered on it
  serial text,
  quantity integer not null default 1 check (quantity > 0),
  status text not null default 'ok' check (status in ('ok', 'repair', 'retired')),
  project_id uuid references public.projects(id) on delete set null, -- null = in the yard
  since date not null default current_date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index equipment_project_idx on public.equipment (project_id);
create unique index equipment_tag_idx on public.equipment (lower(tag)) where tag is not null and tag <> '';
create trigger equipment_touch before update on public.equipment
  for each row execute function public.touch_updated_at();

create table public.equipment_moves (
  id uuid primary key default gen_random_uuid(),
  equipment_id uuid not null references public.equipment(id) on delete cascade,
  from_project_id uuid references public.projects(id) on delete set null,
  to_project_id uuid references public.projects(id) on delete set null,
  moved_on date not null default current_date,
  note text,
  moved_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index equipment_moves_item_idx on public.equipment_moves (equipment_id, moved_on desc);

alter table public.equipment enable row level security;
alter table public.equipment_moves enable row level security;
create policy equipment_staff on public.equipment for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy equipment_moves_staff on public.equipment_moves for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- Photos of an item.
alter table public.documents add column equipment_id uuid references public.equipment(id) on delete cascade;
create index documents_equipment_idx on public.documents (equipment_id);

-- Move items to a job (or back to the yard with p_project_id null), logging each move.
create function public.move_equipment(p_ids uuid[], p_project_id uuid, p_on date default current_date, p_note text default null)
returns integer
language plpgsql security invoker set search_path = public as $$
declare
  v_count integer := 0;
  v_item record;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  for v_item in select id, project_id from public.equipment where id = any(p_ids) for update loop
    if v_item.project_id is not distinct from p_project_id then continue; end if;
    insert into public.equipment_moves (equipment_id, from_project_id, to_project_id, moved_on, note)
      values (v_item.id, v_item.project_id, p_project_id, coalesce(p_on, current_date), nullif(p_note, ''));
    update public.equipment set project_id = p_project_id, since = coalesce(p_on, current_date) where id = v_item.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.move_equipment(uuid[], uuid, date, text) from public, anon;
grant execute on function public.move_equipment(uuid[], uuid, date, text) to authenticated;
