-- Settings > Jarvis greeting: the owner's own recordings of Jarvis's voice (not tied to a job).
-- greeting_voice plays after the opening music in place of the computer voice saying "Good morning";
-- greeting_night plays when Good night is pressed, in place of the computer voice saying "Good night".
alter table public.documents drop constraint documents_doc_kind_check;
alter table public.documents add constraint documents_doc_kind_check
  check (doc_kind in ('file', 'invoice', 'waiver', 'insurance', 'w9', 'photo', 'bid_doc', 'bid', 'greeting_audio', 'greeting_voice', 'greeting_night'));
