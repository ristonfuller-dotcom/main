-- Vendor ledger: keep the Yardi "Payment No" (check #) and "Unpaid Amount"
-- columns on imported ledger rows, so a vendor's page can show what's paid
-- and by which check. Rows imported before this stay blank until re-imported.
alter table public.cost_entries
  add column if not exists payment_no text,
  add column if not exists unpaid numeric(12,2);
