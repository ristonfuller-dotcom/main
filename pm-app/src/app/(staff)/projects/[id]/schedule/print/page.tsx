import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { Gantt } from "@/components/Gantt";
import { criticalPath, jobProgress } from "@/lib/schedule";
import { PrintButton } from "@/components/PrintButton";
import { AutoPrint } from "@/components/AutoPrint";

export const metadata = { title: "Schedule (print)" };

type Task = { id: string; name: string; start_date: string | null; end_date: string | null; waiting_on: string | null; planned_days: number | null; sub_id: string | null; status: string; percent_complete: number; after_task_id: string | null; notes: string | null };

/** A clean, landscape page of one job's schedule for printing or saving as a PDF. */
export default async function SchedulePrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: subs }] = await Promise.all([
    supabase.from("schedule_tasks").select("*").eq("project_id", id).order("start_date").order("sort"),
    supabase.from("subs").select("id, name"),
  ]);
  const tasks = (rows ?? []) as Task[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const taskName = new Map(tasks.map((t) => [t.id, t.name]));
  const progress = jobProgress(tasks);
  const path = criticalPath(tasks);
  const days = (a: string | null, b: string | null) => !a || !b ? null : Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;

  return (
    <div className="print-sheet">
      <style>{"@page { size: landscape; margin: 0.5in; }"}</style>
      <AutoPrint />
      <div className="row no-print" style={{ gap: "0.5rem", marginBottom: "1rem" }}>
        <PrintButton />
        <Link className="btn" href={`/projects/${id}/schedule`}>Back to schedule</Link>
        <span className="small muted">In the print window, pick &quot;Save as PDF&quot; to make a file.</span>
      </div>
      <div className="print-title">
        <h1 style={{ margin: 0 }}>{project.name as string}: Schedule</h1>
        <div className="small muted">
          Printed {date(todayLocal())}{progress !== null ? ` · ${progress}% complete` : ""}{path.finish ? ` · Finish ${date(path.finish)}` : ""}{path.critical.size ? " · Red = critical path (a delay pushes back the finish)" : ""}
        </div>
      </div>
      {tasks.length === 0 ? <p className="muted">No tasks yet.</p> : (
        <>
          <Gantt tasks={tasks.map((t) => ({ ...t, who: t.sub_id ? subName.get(t.sub_id) : null, critical: path.critical.has(t.id), slack: path.slack.get(t.id) ?? null }))} />
          <table className="print-table">
            <thead><tr><th>Task</th><th>Sub</th><th>Start</th><th>Finish</th><th className="right">Days</th><th className="right">% done</th><th className="right">Slack</th></tr></thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.name}
                    {t.after_task_id && taskName.get(t.after_task_id) ? <div className="small muted">Starts after {taskName.get(t.after_task_id)}</div> : null}
                    {!t.start_date && t.waiting_on ? <div className="small muted">Waiting on: {t.waiting_on}</div> : null}
                    {t.notes ? <div className="small muted">{t.notes}</div> : null}
                  </td>
                  <td>{t.sub_id ? subName.get(t.sub_id) : <span className="muted">No sub yet</span>}</td>
                  <td className="nowrap">{t.start_date ? date(t.start_date) : <em>Not scheduled yet</em>}</td>
                  <td className="nowrap">{t.end_date ? date(t.end_date) : ""}</td>
                  <td className="right">{days(t.start_date, t.end_date) ?? t.planned_days ?? ""}</td>
                  <td className="right">{t.status === "done" ? 100 : t.percent_complete}%</td>
                  <td className="right">{t.status === "done" || !path.slack.has(t.id) ? "" : path.critical.has(t.id) ? <span className="crit-note">Critical</span> : `${path.slack.get(t.id)} d`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
