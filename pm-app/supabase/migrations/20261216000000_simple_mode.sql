-- Client features (client estimates, client invoices, change orders, selections,
-- clients list, price list) are hidden unless turned on in Settings. Nothing is
-- deleted. And a check number (or other reference) when a sub invoice is paid.
alter table public.company_settings add column client_features boolean not null default false;
alter table public.sub_invoices add column paid_ref text;
