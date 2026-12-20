-- A client payment brought back from QuickBooks is recorded once. Its reference names the
-- QuickBooks invoice and the running total paid there, so two syncs at the same moment
-- can't both add the same money (the second insert fails and is ignored).
create unique index if not exists client_payments_qbo_once
  on public.client_payments (invoice_id, reference)
  where method = 'QuickBooks';
