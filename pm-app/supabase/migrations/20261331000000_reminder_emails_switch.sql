-- One switch for every email the app sends on a timer: Waiting on items due or
-- late, bids due, insurance about to expire, and waivers to sign after a
-- payment clears. Off until the owner settles the reminder rules (Dec 31, 2026).
-- Emails about something that just happened (invites, hand-offs, invoice
-- status, sign-in links) don't use it.
alter table public.company_settings add column if not exists reminder_emails boolean not null default false;
