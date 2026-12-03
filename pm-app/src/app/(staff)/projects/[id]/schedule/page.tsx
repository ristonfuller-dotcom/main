import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { Gantt } from "@/components/Gantt";
import { MiniCalendar } from "@/components/MiniCalendar";
import { taskMarks } from "@/lib/calendar-marks";
import { jobProgress } from "@/lib/schedule";
import { ProjectHeader } from "@/components/ProjectHeader";
import { delayTask, deleteTask, saveTask, setTaskStatus, shiftTasks } from "../../field-actions";

export const metadata = { title: "Schedule" };

type Task = { id: string; name: string; start_date: string; end_date: string; sub_id: string | null; status: string; percent_complete: number; after_task_id: string | null; notes: string | null };
const PCTS = [0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100];

export default async function SchedulePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { id } = await params;
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: subs }] = await Promise.all([
    supabase.from("schedule_tasks").select("*").eq("project_id", id).order("start_date").order("sort"),
    supabase.from("subs").select("id, name").order("name"),
  ]);
  const tasks = (rows ?? []) as Task[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const today = todayLocal();
  const taskName = new Map(tasks.map((t) => [t.id, t.name]));
  const progress = jobProgress(tasks);
  const late = tasks.filter((t) => t.status !== "done" && t.end_date < today);
  const hidden = (tid: string) => (<><input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={tid} /></>);
  const subSelect = (val?: string | null) => (
    <select name="sub_id" defaultValue={val ?? ""} aria-label="Sub">
      <option value="">No sub yet</option>
      {(subs ?? []).map((s) => <option key={s.id as string} value={s.id as string}>{s.name as string}</option>)}
    </select>
  );

  const afterSelect = (self?: Task) => (
    <select name="after_task_id" defaultValue={self?.after_task_id ?? ""} aria-label="Starts after">
      <option value="">Doesn&apos;t wait on another task</option>
      {tasks.filter((x) => x.id !== self?.id).map((x) => <option key={x.id} value={x.id}>After: {x.name}</option>)}
    </select>
  );

  return (
    <>
      <ProjectHeader
        id={id}
        name={project.name as string}
        title="Schedule"
        active="schedule"
        error={error}
        ok={ok}
        actions={tasks.length > 0 ? (
          <div className="row no-print" style={{ gap: "0.5rem" }}>
            <Link className="btn" href={`/projects/${id}/schedule/print`} target="_blank">Print / Save as PDF</Link>
            <a className="btn" href={`/exports/schedule?project=${id}`}>Download Excel</a>
          </div>
        ) : undefined}
      />
      {progress !== null && (
        <p className="small" style={{ margin: "0 0 0.5rem" }}>
          <strong>{progress}% complete</strong> <span className="muted">(each task&apos;s % done, weighted by how many days it runs)</span>
        </p>
      )}
      {late.length > 0 && <p className="error">{late.length} task{late.length > 1 ? "s are" : " is"} past the end date: {late.map((t) => t.name).join(", ")}.</p>}
      <div className="sched-wrap">
      <section className="card">
        {tasks.length === 0 ? <p className="muted">No tasks yet. Add the first one below.</p> : (
          <Gantt tasks={tasks.map((t) => ({ ...t, who: t.sub_id ? subName.get(t.sub_id) : null }))} />
        )}
        {tasks.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Task</th><th>Sub</th><th>Start</th><th>End</th><th>% done</th><th></th></tr></thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id} className={t.status === "done" ? "done-row" : ""}>
                    <td>
                      {t.name}
                      {t.after_task_id && taskName.get(t.after_task_id) ? <div className="small muted">Starts after {taskName.get(t.after_task_id)}</div> : null}
                      {t.notes ? <div className="small muted">{t.notes}</div> : null}
                    </td>
                    <td className="small">{t.sub_id ? subName.get(t.sub_id) : <span className="muted">No sub yet</span>}</td>
                    <td className="nowrap">{date(t.start_date)}</td>
                    <td className="nowrap">{date(t.end_date)}</td>
                    <td>
                      <form action={setTaskStatus} className="row">
                        {hidden(t.id)}
                        <select name="percent" defaultValue={String(PCTS.includes(t.percent_complete) ? t.percent_complete : t.percent_complete)} aria-label="Percent done">
                          {[...new Set([...PCTS, t.percent_complete])].sort((a, b) => a - b).map((p) => (
                            <option key={p} value={p}>{p === 0 ? "Not started" : p === 100 ? "Done (100%)" : `${p}%`}</option>
                          ))}
                        </select>
                        <button className="btn small">Set</button>
                      </form>
                    </td>
                    <td>
                      <details>
                        <summary className="small">Edit</summary>
                        <form action={saveTask} className="stack" style={{ minWidth: 240, marginTop: 6 }}>
                          {hidden(t.id)}
                          <input name="name" defaultValue={t.name} aria-label="Task" />
                          <label>Start<input name="start_date" type="date" defaultValue={t.start_date} /></label>
                          <label>End<input name="end_date" type="date" defaultValue={t.end_date} /></label>
                          {subSelect(t.sub_id)}
                          {afterSelect(t)}
                          <input name="notes" defaultValue={t.notes ?? ""} placeholder="Notes" />
                          <button className="btn small primary">Save</button>
                        </form>
                        {t.status !== "done" && (
                          <form action={delayTask} className="row" style={{ marginTop: 6 }}>
                            {hidden(t.id)}
                            <span className="small">Running late? Add</span>
                            <input name="days" type="number" defaultValue={1} style={{ width: 60 }} aria-label="Days late" />
                            <span className="small">days</span>
                            <button className="btn small">Push</button>
                          </form>
                        )}
                        <form action={deleteTask}>{hidden(t.id)}<button className="btn small danger">Delete</button></form>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <aside className="card sched-cal no-print"><MiniCalendar today={today} marks={taskMarks(tasks)} /></aside>
      </div>

      <div className="grid-2">
        <form action={saveTask} className="card stack">
          <h2 style={{ margin: 0 }}>Add a task</h2>
          <input type="hidden" name="project_id" value={id} />
          <label>Task<input name="name" required placeholder="e.g. Framing" /></label>
          {tasks.length > 0 && <label>Starts after{afterSelect()}</label>}
          <div className="row">
            <label>Start<input name="start_date" type="date" /></label>
            <label>Days<input name="days" type="number" min="1" placeholder="5" style={{ width: 80 }} /></label>
            <label>or End<input name="end_date" type="date" /></label>
          </div>
          <label>Sub{subSelect()}</label>
          <p className="small muted" style={{ margin: 0 }}>Leave Start blank to begin the day after the task it waits on.</p>
          <div><button className="btn primary">Add task</button></div>
        </form>
        {tasks.length > 0 && (
          <form action={shiftTasks} className="card stack">
            <h2 style={{ margin: 0 }}>Push the schedule</h2>
            <input type="hidden" name="project_id" value={id} />
            <p className="small muted" style={{ margin: 0 }}>Weather or a late delivery that holds up the whole job? Move every task starting on or after a date. If just one task is late, use Edit, then Running late, on that task: only the tasks waiting on it move.</p>
            <div className="row">
              <label>From<input name="from" type="date" defaultValue={today} /></label>
              <label>Days<input name="days" type="number" defaultValue={1} style={{ width: 80 }} /></label>
            </div>
            <div><button className="btn">Push tasks</button></div>
          </form>
        )}
      </div>
    </>
  );
}
