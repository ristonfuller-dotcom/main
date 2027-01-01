-- Daily log by voice: the owner talks at the job, Jarvis writes it up, the owner fixes
-- it and saves. This keeps the words behind each voice entry, and makes saving safe to
-- repeat: a phone that lost signal before hearing "saved" can send the same recording
-- again without the entry landing in the log twice.

create table public.daily_log_voice (
  -- Made on the phone when the recording starts.
  id uuid primary key,
  daily_log_id uuid not null references public.daily_logs(id) on delete cascade,
  heard text not null default '',
  said_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index daily_log_voice_log_idx on public.daily_log_voice (daily_log_id);
alter table public.daily_log_voice enable row level security;
create policy daily_log_voice_staff on public.daily_log_voice for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

-- One log per job per day: words are added below what's already there, in one step, so
-- nothing typed meanwhile is lost. Weather, temperature and crew change only when given.
-- Runs as the person saving, so the usual staff-only rules on daily logs apply.
create function public.save_voice_log(
  p_id uuid, p_project_id uuid, p_date date, p_weather text, p_temp int, p_crew int,
  p_work text, p_issues text, p_heard text
) returns table (log_id uuid, already boolean)
language plpgsql set search_path = public as $$
declare
  v_log uuid;
  v_work text := nullif(btrim(p_work), '');
  v_issues text := nullif(btrim(p_issues), '');
  v_weather text := nullif(btrim(p_weather), '');
begin
  perform pg_advisory_xact_lock(hashtextextended('voice_log:' || p_id::text, 0));
  select v.daily_log_id into v_log from public.daily_log_voice v where v.id = p_id;
  if v_log is not null then
    return query select v_log, true;
    return;
  end if;
  if v_work is null and v_issues is null and v_weather is null and p_temp is null and p_crew is null then
    raise exception 'The log is empty. Write something first.';
  end if;
  insert into public.daily_logs as l (project_id, log_date, weather, temp_f, crew_count, work_done, issues)
    values (p_project_id, p_date, v_weather, p_temp, p_crew, v_work, v_issues)
  on conflict (project_id, log_date) do update set
    weather = coalesce(excluded.weather, l.weather),
    temp_f = coalesce(excluded.temp_f, l.temp_f),
    crew_count = coalesce(excluded.crew_count, l.crew_count),
    work_done = nullif(concat_ws(E'\n', nullif(btrim(l.work_done), ''), excluded.work_done), ''),
    issues = nullif(concat_ws(E'\n', nullif(btrim(l.issues), ''), excluded.issues), '')
  returning l.id into v_log;
  insert into public.daily_log_voice (id, daily_log_id, heard) values (p_id, v_log, left(coalesce(p_heard, ''), 20000));
  return query select v_log, false;
end;
$$;
revoke all on function public.save_voice_log(uuid, uuid, date, text, int, int, text, text, text) from public, anon;
grant execute on function public.save_voice_log(uuid, uuid, date, text, int, int, text, text, text) to authenticated;
