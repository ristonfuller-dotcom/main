-- Starter price list. Edit or delete freely in the app (Price list page).
-- Cost types follow the plan: the Job Board's six categories plus Freight for
-- Alaska barge and shipping costs. Cost codes are a short residential list.

insert into public.cost_types (name, sort) values
  ('Materials', 1), ('Labor', 2), ('Subs', 3), ('Equipment', 4),
  ('Permits', 5), ('Freight', 6), ('Other', 7)
on conflict (name) do nothing;

insert into public.cost_codes (code, name, sort) values
  ('01', 'General conditions', 1),
  ('02', 'Demolition', 2),
  ('03', 'Concrete', 3),
  ('06', 'Framing and carpentry', 6),
  ('07', 'Roofing, siding and insulation', 7),
  ('08', 'Doors and windows', 8),
  ('09', 'Finishes', 9),
  ('10', 'Specialties', 10),
  ('22', 'Plumbing', 22),
  ('23', 'Heating and ventilation', 23),
  ('26', 'Electrical', 26),
  ('31', 'Sitework', 31),
  ('99', 'Freight and shipping', 99)
on conflict (code) do nothing;

insert into public.catalog_items (cost_code_id, cost_type_id, name, unit, unit_cost, markup_pct, taxable)
select cc.id, ct.id, v.name, v.unit, v.unit_cost, v.markup_pct, false
from (values
  ('01', 'Labor',     'Project management',            'hr',  65.00, 25),
  ('01', 'Permits',   'Building permit',               'ea', 450.00,  0),
  ('01', 'Equipment', 'Dumpster, 20 yd',               'ea', 650.00, 15),
  ('02', 'Labor',     'Demolition labor',              'hr',  55.00, 25),
  ('06', 'Labor',     'Carpenter',                     'hr',  70.00, 25),
  ('06', 'Materials', '2x6 stud, 8 ft',                'ea',  11.50, 20),
  ('07', 'Materials', 'R-21 batt insulation',          'sf',   1.40, 20),
  ('09', 'Materials', 'Drywall, 1/2 in, 4x8',          'ea',  19.00, 20),
  ('09', 'Subs',      'Drywall hang and finish',       'sf',   3.25, 15),
  ('09', 'Subs',      'Interior paint',                'sf',   2.10, 15),
  ('09', 'Materials', 'Tile allowance',                'sf',   8.00,  0),
  ('22', 'Subs',      'Plumbing rough-in, bathroom',   'ea', 3200.00, 15),
  ('26', 'Subs',      'Electrical rough-in, bathroom', 'ea', 2400.00, 15),
  ('99', 'Freight',   'Barge freight',                 'lb',   0.45, 10)
) as v(code, type, name, unit, unit_cost, markup_pct)
join public.cost_codes cc on cc.code = v.code
join public.cost_types ct on ct.name = v.type
where not exists (select 1 from public.catalog_items);
