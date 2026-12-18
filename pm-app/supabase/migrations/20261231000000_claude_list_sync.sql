-- Claude can add to the shared list and keep it in step with the Tasks list
-- in Claude. Each item Claude adds carries where it came from and a link back
-- to its task there, so the same task is never added twice, and a last-changed
-- time so a sync can tell which side changed most recently.

alter table public.todos add column if not exists source text;        -- 'claude' when Claude added or linked it
alter table public.todos add column if not exists external_ref text;  -- the task's link in Claude
alter table public.todos add column if not exists updated_at timestamptz not null default now();

create unique index if not exists todos_external_ref_idx on public.todos (external_ref) where external_ref is not null;

drop trigger if exists todos_touch on public.todos;
create trigger todos_touch before update on public.todos
  for each row execute function public.touch_updated_at();
