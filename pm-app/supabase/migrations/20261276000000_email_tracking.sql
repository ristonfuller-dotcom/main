-- Email tracking: an email thread that needs something, kept as a "Waiting on"
-- item so it gets the same owner, due date, reminders and history.
--
-- The thread itself stays in the mailbox. We keep who it's from, the subject,
-- when the newest message came, a link and a line or two on what's needed, not
-- the message itself. email_state says whose move
-- it is:
--   answer     they wrote and nobody has answered
--   promised   we answered "I'll get back to you" and haven't yet
--   their_turn we wrote and are waiting to hear back
alter table public.waiting_items
  add column email_key text,          -- the mailbox's id for the conversation
  add column email_from text,
  add column email_subject text,
  add column email_at timestamptz,    -- the newest message this item knows about
  add column email_state text check (email_state in ('answer', 'promised', 'their_turn')),
  add constraint waiting_items_email_both check ((email_key is null) = (email_state is null));

-- One item per conversation, however often the mailbox is checked.
create unique index waiting_items_email_key_idx on public.waiting_items (email_key) where email_key is not null;

-- Mail is more private than the rest of the list: only owners, and whoever the
-- item was handed to, see an item that came from an email.
drop policy waiting_items_staff on public.waiting_items;
create policy waiting_items_staff on public.waiting_items for all to authenticated
  using (public.is_staff() and (email_key is null or public.is_owner() or owner_id = auth.uid()))
  with check (public.is_staff() and (email_key is null or public.is_owner() or owner_id = auth.uid()));

-- The history follows its item (the lookup below goes through the policy above).
drop policy waiting_item_notes_staff on public.waiting_item_notes;
create policy waiting_item_notes_staff on public.waiting_item_notes for all to authenticated
  using (public.is_staff() and exists (select 1 from public.waiting_items w where w.id = item_id))
  with check (public.is_staff() and exists (select 1 from public.waiting_items w where w.id = item_id));
