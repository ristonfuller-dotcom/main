import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date } from "@/lib/format";
import { Gantt } from "@/components/Gantt";
import { ProjectHeader } from "@/components/ProjectHeader";
import { deleteTask, saveTask, setTaskStatus, shiftTasks } from "../../field-actions";

export const metadata = { title: "Schedule" };

type Task = { id: string; name: string; start_date: string; end_date: string; sub_id: string | null; status: string; notes: string | null };
const STATUS: Record<string, string> = { not_started: "Not started", in_progress: "In progress", done: "Done" };

export default async function SchedulePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: subs }] = await Promise.all([
    supabase.from("schedule_tasks").select("*").eq("project_id", id).order("start_date").order("sort"),
    supabase.from("subs").select("id, name").order("name"),
  ]);
  const tasks = (rows ?? []) as Task[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const today = new Date().toISOString().slice(0, 10);
  const late = tasks.filter((t) => t.status !== "done" && t.end_date < today);
  const hidden = (tid: string) => (<><input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={tid} /></>);
  const subSelect = (val?: string | null) => (
    <select name="sub_id" defaultValue={val ?? ""} aria-label="Sub">
      <option value="">Our crew</option>
      {(subs ?? []).map((s) => <option key={s.id as string} value={s.id as string}>{s.name as string}</option>)}
    </select>
  );

  return (
    <>
      <ProjectHeader id={id} name={project.name as string} title="Schedule" active="schedule" error={error} />
      {late.length > 0 && <p className="error">{late.length} task{late.length > 1 ? "s are" : " is"} past the end date: {late.map((t) => t.name).join(", ")}.</p>}
      <section className="card">
        {tasks.length === 0 ? <p className="muted">No tasks yet. Add the first one below.</p> : (
          <Gantt tasks={tasks.map((t) => ({ ...t, who: t.sub_id ? subName.get(t.sub_id) : null }))} />
        )}
        {tasks.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Task</th><th>Who</th><th>Start</th><th>End</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id} className={t.status === "done" ? "done-row" : ""}>
                    <td>{t.name}{t.notes ? <div className="small muted">{t.notes}</div> : null}</td>
                    <td className="small">{t.sub_id ? subName.get(t.sub_id) : "Our crew"}</td>
                    <td className="nowrap">{date(t.start_date)}</td>
                    <td className="nowrap">{date(t.end_date)}</td>
                    <td>
                      <form action={setTaskStatus} className="row">
                        {hidden(t.id)}
                        <select name="status" defaultValue={t.status} aria-label="Status">
                          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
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
                          <input name="notes" defaultValue={t.notes ?? ""} placeholder="Notes" />
                          <button className="btn small primary">Save</button>
                        </form>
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

      <div className="grid-2">
        <form action={saveTask} className="card stack">
          <h2 style={{ margin: 0 }}>Add a task</h2>
          <input type="hidden" name="project_id" value={id} />
          <label>Task<input name="name" required placeholder="e.g. Framing" /></label>
          <div className="row">
            <label>Start<input name="start_date" type="date" required /></label>
            <label>Days<input name="days" type="number" min="1" placeholder="5" style={{ width: 80 }} /></label>
            <label>or End<input name="end_date" type="date" /></label>
          </div>
          <label>Who{subSelect()}</label>
          <div><button className="btn primary">Add task</button></div>
        </form>
        {tasks.length > 0 && (
          <form action={shiftTasks} className="card stack">
            <h2 style={{ margin: 0 }}>Push the schedule</h2>
            <input type="hidden" name="project_id" value={id} />
            <p className="small muted" style={{ margin: 0 }}>Weather or a late delivery? Move every task starting on or after a date.</p>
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
