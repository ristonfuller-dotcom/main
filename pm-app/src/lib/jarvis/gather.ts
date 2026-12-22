// What Jarvis knows about today, read as the owner: weather, deadlines, waiting-on items
// and the Today list. Used by the morning briefing, the status report and weather answers.
import "server-only";
import { asUser } from "@/lib/local/db";
import { criticalPath } from "@/lib/schedule";
import { getWeather, WASILLA, type Place, type Weather } from "./weather";
import { weatherConcerns, type ActiveTask, type Concern } from "./concerns";
import { alaskaClock, type BriefingFacts } from "./briefing-text";

type Tx = Parameters<Parameters<typeof asUser>[1]>[0];
export async function q<T>(tx: Tx, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query<T>(sql, params)).rows;
}

const ACTIVE = "('signed','active','punch_list')";

export type LateTask = { job: string; task: string; due: string; critical: boolean };
/** The facts plus the parts the status report and weather answers need whole, not trimmed for the briefing. */
export type Gathered = { facts: BriefingFacts; place: Place; jobs: string[]; active: ActiveTask[]; late: LateTask[] };

/** Everything the briefing talks about, read as the owner. */
export async function gatherFacts(userId: string, now: Date = new Date()): Promise<BriefingFacts> {
  return (await gather(userId, now)).facts;
}

export async function gather(userId: string, now: Date = new Date()): Promise<Gathered> {
  const clock = alaskaClock(now);
  const today = clock.day;
  const in7 = new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);

  const data = await asUser(userId, async (tx) => {
    const settings = (await q<{ weather_place: string; weather_lat: number; weather_lon: number; name: string }>(tx, "select weather_place, weather_lat, weather_lon, name from public.company_settings limit 1"))[0];
    const me = (await q<{ full_name: string | null }>(tx, "select full_name from public.profiles where id = auth.uid()"))[0];
    const jobs = await q<{ id: string; number: number; name: string }>(tx, `select id, number, name from public.projects where status in ${ACTIVE} order by name`);
    const ids = jobs.map((j) => j.id);
    const tasks = ids.length
      ? await q<{ id: string; project_id: string; name: string; start_date: string | null; end_date: string | null; after_task_id: string | null; status: string }>(
          tx,
          "select id, project_id, name, start_date::text, end_date::text, after_task_id, status::text from public.schedule_tasks where project_id = any($1::uuid[])",
          [ids],
        )
      : [];
    const waiting = await q<{ title: string; waiting_for: string | null; due_date: string | null; job: string | null; owner: string | null; mine: boolean }>(
      tx,
      `select w.title, w.waiting_for, w.due_date::text as due_date, j.name as job,
              coalesce(nullif(p.full_name, ''), p.email) as owner, w.owner_id = auth.uid() as mine
         from public.waiting_items w
         left join public.projects j on j.id = w.project_id
         left join public.profiles p on p.id = w.owner_id
        where w.done_at is null
        order by w.due_date nulls last limit 30`,
    );
    const list = await q<{ title: string; job: string | null; due_date: string | null; planned_for: string | null }>(
      tx,
      `select t.title, p.name as job, t.due_date::text as due_date, t.planned_for::text as planned_for
         from public.todos t left join public.projects p on p.id = t.project_id
        where t.done_at is null and t.assigned_sub_id is null
          and (t.planned_for <= $1::date or t.due_date <= $1::date)
        order by coalesce(t.due_date, t.planned_for) limit 15`,
      [today],
    );
    const bills = (await q<{ n: number }>(tx, "select count(*)::int as n from public.sub_invoices where status = 'submitted'"))[0]?.n ?? 0;
    const bids = (await q<{ n: number }>(tx, "select count(*)::int as n from public.sub_bids where status = 'submitted'"))[0]?.n ?? 0;
    return { settings, me, jobs, tasks, waiting, list, bills, bids };
  });

  // Deadlines: late tasks, and critical-path tasks finishing within a week; each job's finish date.
  const deadlines: BriefingFacts["deadlines"] = [];
  const finishes: BriefingFacts["jobFinishes"] = [];
  const active: ActiveTask[] = [];
  for (const job of data.jobs) {
    const jt = data.tasks.filter((t) => t.project_id === job.id);
    const path = criticalPath(jt);
    if (path.finish) {
      const finish = path.finish;
      const daysLeft = Math.round((Date.parse(finish) - Date.parse(today)) / 86400000);
      const openCritical = jt.filter((t) => path.critical.has(t.id) && t.status !== "done").length;
      if (daysLeft >= 0) finishes.push({ job: job.name, finish, daysLeft, openCritical });
    }
    for (const t of jt) {
      if (t.status === "done" || !t.end_date || !t.start_date) continue;
      if (t.start_date <= in7 && t.end_date >= today) active.push({ job: job.name, name: t.name, start_date: t.start_date, end_date: t.end_date });
      const late = t.end_date < today;
      const soonCritical = path.critical.has(t.id) && t.end_date <= in7;
      if (late || soonCritical) deadlines.push({ job: job.name, task: t.name, due: t.end_date, late, critical: path.critical.has(t.id) });
    }
  }
  deadlines.sort((a, b) => Number(b.late) - Number(a.late) || a.due.localeCompare(b.due));

  const s = data.settings;
  const place: Place = s ? { name: s.weather_place || WASILLA.name, lat: Number(s.weather_lat), lon: Number(s.weather_lon) } : WASILLA;
  let weather: Weather | null = null;
  let concerns: Concern[] = [];
  try {
    weather = await getWeather(place);
    concerns = weatherConcerns(weather, active);
  } catch (e) {
    console.warn("[briefing] weather unavailable", (e as Error).message);
  }

  const facts: BriefingFacts = {
    clock,
    name: data.me?.full_name ?? null,
    weather,
    weatherConcerns: concerns,
    calendar: null, // no calendar connected yet
    deadlines: deadlines.slice(0, 8),
    jobFinishes: finishes.sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 5),
    waiting: data.waiting.map((w) => ({ ...w, late: !!w.due_date && w.due_date < today, dueToday: w.due_date === today })).slice(0, 10),
    todayList: data.list.map((t) => ({ ...t, late: !!(t.due_date && t.due_date < today) })),
    counts: { billsToApprove: data.bills, bidsIn: data.bids },
  };
  const late = deadlines.filter((d) => d.late).map((d) => ({ job: d.job, task: d.task, due: d.due, critical: d.critical }));
  return { facts, place, jobs: data.jobs.map((j) => j.name), active, late };
}
