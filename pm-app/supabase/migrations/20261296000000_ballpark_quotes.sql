-- A supplier's current price that the ballpark uses instead of scaling what a
-- past job paid (src/lib/ballpark.ts). One quote per item; countertops is the
-- only item so far: the price per square foot of top, the square feet in the
-- kitchen quoted (used for a kitchen not measured yet), and each sink cutout. Kept as data so a new quote needs no code change.
create table public.ballpark_quotes (
  item text primary key check (item in ('countertops')),
  supplier text not null check (length(trim(supplier)) between 1 and 120),
  quoted_on date,
  material text,
  sf_price numeric(12,2) not null check (sf_price > 0),
  kitchen_sf numeric(8,2) not null check (kitchen_sf > 0),
  sink_price numeric(12,2) not null default 0 check (sink_price >= 0),
  updated_at timestamptz not null default now()
);

alter table public.ballpark_quotes enable row level security;
create policy ballpark_quotes_staff on public.ballpark_quotes for all to authenticated
  using (public.is_staff()) with check (public.is_staff());
