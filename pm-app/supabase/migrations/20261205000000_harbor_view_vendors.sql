-- Vendor categories Riston confirmed on 2026-12-02 for the Harbor View ledger.
-- Remembered for future imports, and applied now to any of their costs still
-- filed as "Uncategorized". Categories already set by hand are left alone.

insert into public.vendor_categories (vendor, category) values
  ('fuller group llc', 'Project Management'),
  ('durable construction', 'Framing & Siding'),
  ('premier alaska inc', 'Excavation & Sitework'),
  ('northland property services, inc.', 'Paving'),
  ('denali consulting llc', 'Site Safety & Barriers'),
  ('legendary homes of alaska', 'Interior Finishes'),
  ('jz contracting', 'Interior Finishes'),
  ('shawn fuller', 'Plumbing'),
  ('mars investments llc', 'In-House Labor'),
  ('land max', 'Landscaping & Hydroseed'),
  ('knox company', 'Fire Safety & Access'),
  ('settlers bay tesoro', 'Temp Heat & Fuel'),
  ('circle k', 'Temp Heat & Fuel'),
  ('settler bay lodge', 'Temp Heat & Fuel'),
  ('icebox services', 'Temporary Facilities'),
  ('inkspot', 'Plans & Printing'),
  ('three bears gas station - wasilla', 'Taxes & Fees')
on conflict (vendor) do nothing;

update public.cost_entries c
  set category = v.category
  from public.vendor_categories v
  where c.category = 'Uncategorized'
    and lower(trim(c.vendor)) = v.vendor;
