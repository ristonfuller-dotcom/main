-- A budget line can be marked "finished: no more bills coming". The projected
-- final cost then stops at what was spent on it, instead of counting the rest
-- of its budget or contract as still to come.
alter table public.budget_lines add column if not exists finished boolean not null default false;
