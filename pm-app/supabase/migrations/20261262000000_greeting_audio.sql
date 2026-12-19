-- Settings > Jarvis greeting > "Use my own greeting audio": an owner-uploaded sound file
-- (not tied to a job) that plays in place of the built-in sound and voice.
alter table public.documents drop constraint documents_doc_kind_check;
alter table public.documents add constraint documents_doc_kind_check
  check (doc_kind in ('file', 'invoice', 'waiver', 'insurance', 'w9', 'photo', 'bid_doc', 'bid', 'greeting_audio'));
