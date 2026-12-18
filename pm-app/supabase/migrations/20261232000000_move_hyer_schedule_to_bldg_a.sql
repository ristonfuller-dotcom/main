-- One-time fix (2026-12-18, asked by Riston): the Bldg A schedule was started
-- by mistake on "Hyer Spur Industrial Park Site Work" (job 35). Move every
-- schedule task, with its dates, % done, notes, links between tasks, original
-- dates and its change history, to "Hyer Spur Industrial Park Bldg A" (job 34).
-- Only changes which job the rows belong to; nothing else is touched. Does
-- nothing on a copy that doesn't have both jobs.
do $$
declare
  v_from uuid := '09ec05dc-0bb3-4bf9-9dc3-a9aff9c5c1a6'; -- Site Work
  v_to   uuid := '9b5e01f6-5672-444b-9809-535eb84f1b0a'; -- Bldg A
begin
  if exists (select 1 from public.projects where id = v_from)
     and exists (select 1 from public.projects where id = v_to) then
    update public.schedule_tasks set project_id = v_to where project_id = v_from;
    update public.schedule_task_changes set project_id = v_to where project_id = v_from;
  end if;
end;
$$;
