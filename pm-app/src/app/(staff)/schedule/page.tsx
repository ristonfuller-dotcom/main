import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { Gantt } from "@/components/Gantt";
import { PrintButton } from "@/components/PrintButton";
import { MiniCalendar } from "@/components/MiniCalendar";
import { taskMarks } from "@/lib/calendar-marks";
import { criticalPath, jobProgress } from "@/lib/schedule";

export const metadata = { title: "Schedule" };

type Task = { id: string; project_id: string; name: string; start_date: string | null; end_date: string | null; waiting_on: string | null; sub_id: string | null; status: string; percent_complete: number; after_task_id: string | null };

/** Every job's schedule on one page. Tasks are added and changed on each job's Schedule tab. */
export default async function AllSchedulesPage() {
  const supabase = await createClient();
  const [{ data: projects }, { data: rows }, { data: subs }] = await Promise.all([
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, waiting_on, sub_id, status, percent_complete, after_task_id").order("start_date"),
    supabase.from("subs").select("id, name"),
  ]);
  const tasks = (rows ?? []) as Task[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const today = todayLocal();
  const in14 = todayLocal(14);
  const jobs = ((projects ?? []) as { id: string; name: string; status: string }[]).filter((p) => !["lost", "done"].includes(p.status));
  const byJob = new Map<string, Task[]>();
  for (const t of tasks) byJob.set(t.project_id, [...(byJob.get(t.project_id) ?? []), t]);
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const late = tasks.filter((t): t is Task & { start_date: string; end_date: string } => !!t.end_date && t.status !== "done" && t.end_date < today && jobName.has(t.project_id));
  const soon = tasks.filter((t): t is Task & { start_date: string; end_date: string } => !!t.start_date && !!t.end_date && t.status !== "done" && t.end_date >= today && t.start_date <= in14 && jobName.has(t.project_id));
  const who = (t: Task) => (t.sub_id ? subName.get(t.sub_id) : "No sub yet");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Schedule</h1>
          <div className="small muted">Every job in one place. To add or change tasks, open the job&apos;s schedule.</div>
        </div>
        <div className="row no-print" style={{ gap: "0.5rem" }}>
          <PrintButton />
          <a className="btn" href="/exports/schedule">Download Excel</a>
        </div>
      </div>

      <div className="sched-wrap">
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Next two weeks</h2>
        {late.length === 0 && soon.length === 0 ? (
          <p className="muted">Nothing scheduled in the next two weeks.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Job</th><th>Task</th><th>Sub</th><th>Start</th><th>End</th><th className="right">Done</th></tr></thead>
              <tbody>
                {[...late, ...soon].map((t) => (
                  <tr key={t.id}>
                    <td><Link href={`/projects/${t.project_id}/schedule`}>{jobName.get(t.project_id)}</Link></td>
                    <td>{t.name}{t.end_date < today ? <span className="late"> · late</span> : null}</td>
                    <td className="small">{who(t)}</td>
                    <td className="nowrap">{date(t.start_date)}</td>
                    <td className="nowrap">{date(t.end_date)}</td>
                    <td className="right">{t.percent_complete}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <aside className="card sched-cal no-print"><MiniCalendar today={today} marks={taskMarks(tasks.filter((t) => jobName.has(t.project_id)), (t) => `${jobName.get((t as Task).project_id)}: ${t.name}`)} /></aside>
      </div>

      {jobs.map((j) => {
        const list = byJob.get(j.id) ?? [];
        return (
          <section key={j.id} className="card">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0 }}>
                {j.name}
                {list.length ? <span className="muted small" style={{ fontWeight: 400 }}> · {jobProgress(list)}% complete</span> : null}
              </h2>
              <Link className="btn small" href={`/projects/${j.id}/schedule`}>{list.length ? "Open schedule" : "Add tasks"}</Link>
            </div>
            {list.length ? (
              <div style={{ marginTop: "0.75rem" }}>
                <Gantt tasks={(() => { const path = criticalPath(list); return list.map((t) => ({ ...t, who: t.sub_id ? subName.get(t.sub_id) : null, critical: path.critical.has(t.id), slack: path.slack.get(t.id) ?? null })); })()} />
                {list.some((t) => !t.start_date) && (
                  <p className="small" style={{ marginBottom: 0 }}>
                    <strong>Not scheduled yet:</strong>{" "}
                    {list.filter((t) => !t.start_date).map((t) => `${t.name}${t.waiting_on ? ` (waiting on ${t.waiting_on})` : ""}`).join(", ")}
                  </p>
                )}
              </div>
            ) : (
              <p className="muted small">No tasks yet.</p>
            )}
          </section>
        );
      })}
    </>
  );
}
