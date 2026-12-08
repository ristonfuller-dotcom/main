import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, localDate } from "@/lib/format";

export const metadata = { title: "Schedule history" };

type Task = {
  id: string; project_id: string; name: string; sub_id: string | null; status: string;
  start_date: string | null; end_date: string | null;
  baseline_start: string | null; baseline_end: string | null;
  actual_start: string | null; actual_finish: string | null;
};
type Change = { id: string; project_id: string; task_id: string | null; task_name: string; changed_at: string; changed_by_name: string | null; old_start: string | null; old_end: string | null; new_start: string | null; new_end: string | null; reason: string | null };

const span = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const range = (a: string | null, b: string | null) => (!a || !b ? "No dates" : a === b ? date(a) : `${date(a)} to ${date(b)}`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : 0);
const lateText = (n: number) => (n > 0 ? `${plural(n, "day")} late` : n < 0 ? `${plural(-n, "day")} early` : "On time");

/**
 * What was planned versus what happened, for planning future jobs. Kept off the
 * schedule itself: the app records first-planned dates, every date move, and the
 * real start and finish (from % done) in the background.
 */
export default async function ScheduleHistoryPage({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  const { job } = await searchParams;
  const supabase = await createClient();
  let tq = supabase.from("schedule_tasks").select("id, project_id, name, sub_id, status, start_date, end_date, baseline_start, baseline_end, actual_start, actual_finish").order("baseline_start");
  let cq = supabase.from("schedule_task_changes").select("id, project_id, task_id, task_name, changed_at, changed_by_name, old_start, old_end, new_start, new_end, reason").order("changed_at", { ascending: false }).limit(500);
  if (job) { tq = tq.eq("project_id", job); cq = cq.eq("project_id", job); }
  const [{ data: projects }, { data: taskRows }, { data: subs }, { data: changeRows }] = await Promise.all([
    supabase.from("projects").select("id, name").order("name"),
    tq,
    supabase.from("subs").select("id, name, trade"),
    cq,
  ]);
  const jobName = new Map(((projects ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  const sub = new Map(((subs ?? []) as { id: string; name: string; trade: string | null }[]).map((s) => [s.id, s]));
  const tasks = ((taskRows ?? []) as Task[]).filter((t) => t.baseline_start && t.baseline_end && t.start_date && t.end_date);
  const changes = (changeRows ?? []) as Change[];
  const moves = new Map<string, number>();
  for (const c of changes) if (c.task_id) moves.set(c.task_id, (moves.get(c.task_id) ?? 0) + 1);

  const finished = tasks.filter((t) => t.actual_start && t.actual_finish);
  const tradeOf = (t: Task) => (t.sub_id ? sub.get(t.sub_id)?.trade || sub.get(t.sub_id)?.name : null) ?? "No sub set";
  const byTrade = new Map<string, Task[]>();
  for (const t of finished) byTrade.set(tradeOf(t), [...(byTrade.get(tradeOf(t)) ?? []), t]);
  const planned = (t: Task) => span(t.baseline_start!, t.baseline_end!) + 1;
  const actual = (t: Task) => span(t.actual_start!, t.actual_finish!) + 1;
  const late = (t: Task) => span(t.baseline_end!, t.actual_finish ?? t.end_date!);

  return (
    <>
      <div className="crumbs"><Link href="/schedule">Schedule</Link></div>
      <div className="page-head">
        <div>
          <h1>Schedule history</h1>
          <div className="small muted">What was planned versus what really happened, to plan the next job. This is kept in the background: nothing extra to fill in on the schedule.</div>
        </div>
        <form className="row no-print" style={{ gap: "0.5rem" }}>
          <select name="job" defaultValue={job ?? ""} aria-label="Job">
            <option value="">All jobs</option>
            {[...jobName.entries()].map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
          <button className="btn">Show</button>
        </form>
      </div>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>How long each trade really takes</h2>
        {byTrade.size === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nothing finished yet. When a task is set to 100% done, it shows up here with its planned and actual days.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Trade</th><th className="right">Tasks done</th><th className="right">Planned days (avg)</th><th className="right">Actual days (avg)</th><th className="right">Finished (avg)</th></tr></thead>
              <tbody>
                {[...byTrade.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([trade, list]) => {
                  const p = avg(list.map(planned)), a = avg(list.map(actual)), l = avg(list.map(late));
                  return (
                    <tr key={trade}>
                      <td>{trade}</td>
                      <td className="right">{list.length}</td>
                      <td className="right">{p}</td>
                      <td className={`right ${a > p ? "late" : ""}`}>{a}</td>
                      <td className={`right small ${l > 0 ? "late" : ""}`}>{lateText(l)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Each task: first plan vs now</h2>
        {tasks.length === 0 ? <p className="muted" style={{ margin: 0 }}>No tasks yet.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr>{!job && <th>Job</th>}<th>Task</th><th>First planned</th><th>Actual, or current plan</th><th className="right">Times moved</th><th className="right">Finish</th></tr></thead>
              <tbody>
                {tasks.map((t) => {
                  const done = Boolean(t.actual_finish);
                  const l = late(t);
                  return (
                    <tr key={t.id}>
                      {!job && <td className="small"><Link href={`/projects/${t.project_id}/schedule`}>{jobName.get(t.project_id)}</Link></td>}
                      <td>{t.name}{t.sub_id ? <div className="small muted">{sub.get(t.sub_id)?.name}</div> : null}</td>
                      <td className="small nowrap">{range(t.baseline_start, t.baseline_end)}</td>
                      <td className="small nowrap">
                        {done ? range(t.actual_start, t.actual_finish) : range(t.start_date, t.end_date)}
                        <div className="muted">{done ? "Done" : t.actual_start ? `Started ${date(t.actual_start)}` : "Not started"}</div>
                      </td>
                      <td className="right">{moves.get(t.id) ?? 0}</td>
                      <td className={`right small nowrap ${l > 0 ? "late" : ""}`}>{done ? lateText(l) : l > 0 ? `Running ${plural(l, "day")} behind` : l < 0 ? `${plural(-l, "day")} ahead` : "On plan"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Every date change</h2>
        {changes.length === 0 ? <p className="muted" style={{ margin: 0 }}>No date changes yet. From now on, every time a date moves it is saved here.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th>{!job && <th>Job</th>}<th>Task</th><th>Was</th><th>Now</th><th>Why</th><th>Who</th></tr></thead>
              <tbody>
                {changes.map((c) => (
                  <tr key={c.id}>
                    <td className="small nowrap">{date(localDate(c.changed_at))}</td>
                    {!job && <td className="small">{jobName.get(c.project_id)}</td>}
                    <td>{c.task_name}</td>
                    <td className="small nowrap">{range(c.old_start, c.old_end)}</td>
                    <td className="small nowrap">{range(c.new_start, c.new_end)}</td>
                    <td className="small">{c.reason ?? <span className="muted">Changed by hand</span>}</td>
                    <td className="small muted">{c.changed_by_name ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
