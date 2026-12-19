-- "Who owns it" scope map (2026-12-19). The map itself is worked out from the
-- packages' checklists and the awarded subs' answers (src/lib/scope-map.ts).
-- This table only keeps what the office says by hand about one item on one
-- job: who handles it ("Us", "Owner supplies", a sub's name) when no awarded
-- sub carries it, or "both, each their own" when two do.

create table public.scope_map_owners (
  project_id uuid not null references public.projects(id) on delete cascade,
  item_key text not null check (length(item_key) between 1 and 200),
  handled_by text not null check (length(trim(handled_by)) between 1 and 120),
  note text check (note is null or length(note) <= 500),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (project_id, item_key)
);

alter table public.scope_map_owners enable row level security;
create policy scope_map_owners_staff on public.scope_map_owners for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
