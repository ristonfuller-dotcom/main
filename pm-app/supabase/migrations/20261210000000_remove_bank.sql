-- Bank reconciliation moved to QuickBooks (Riston, 2026-12-02): the Job
-- Manager runs the jobs, QuickBooks keeps the books. Remove the bank tables
-- from any copy that already created them.
drop function if exists public.reconcile_bank_statement(uuid, text);
drop function if exists public.bank_statement_checks(uuid);
drop table if exists public.bank_lines;
drop table if exists public.bank_book_entries;
drop table if exists public.bank_statements;
drop table if exists public.bank_accounts;
drop function if exists public.guard_bank_lines();
drop function if exists public.guard_bank_statement();
drop type if exists public.bank_statement_status;
