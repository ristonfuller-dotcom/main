-- The building questionnaire (src/lib/ballpark.ts): what a building is (lot,
-- stories, bedrooms, baths, countertops...), for one being thought about or
-- for one of our own jobs. Past jobs' answers are what a new building's cost
-- is scaled from. The questions live in the app, so the answers are one JSON
-- object. For a job, its type, square feet and units stay on the job itself.
create table public.building_facts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  project_id uuid unique references public.projects(id) on delete cascade,
  facts jsonb not null default '{}'::jsonb check (jsonb_typeof(facts) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.building_facts enable row level security;
create policy building_facts_staff on public.building_facts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
