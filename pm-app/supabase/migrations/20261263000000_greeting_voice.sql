-- Settings > Jarvis greeting > "Jarvis's morning voice": an owner-uploaded recording (not tied to a job)
-- that plays after the opening music in place of the computer voice saying "Good morning".
alter table public.documents drop constraint documents_doc_kind_check;
alter table public.documents add constraint documents_doc_kind_check
  check (doc_kind in ('file', 'invoice', 'waiver', 'insurance', 'w9', 'photo', 'bid_doc', 'bid', 'greeting_audio', 'greeting_voice'));
