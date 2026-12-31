import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, localDate, todayLocal } from "@/lib/format";
import { Gantt } from "@/components/Gantt";
import { MiniCalendar } from "@/components/MiniCalendar";
import { EditDetails } from "@/components/EditDetails";
import { taskMarks } from "@/lib/calendar-marks";
import { ownerBehind, ownerRows, type ShareRow } from "@/lib/owner-schedule";
import { clientFeaturesOn } from "@/lib/settings";
import { criticalPath, isDated, jobProgress } from "@/lib/schedule";
import { ProjectHeader } from "@/components/ProjectHeader";
import { SubDates } from "@/components/SubDates";
import { answerState, type DateAnswer } from "@/lib/task-answers";
import { OrderAhead } from "@/components/OrderAhead";
import { TaskDates } from "@/components/TaskDates";
import { TaskPercent } from "@/components/TaskPercent";
import { delayTask, deleteTask, saveTask, shiftTasks } from "../../field-actions";

export const metadata = { title: "Schedule" };

type Task = { id: string; name: string; start_date: string | null; end_date: string | null; waiting_on: string | null; planned_days: number | null; sub_id: string | null; status: string; percent_complete: number; after_task_id: string | null; notes: string | null };

export default async function SchedulePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { id } = await params;
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: subs }, { data: shares }, clientsOn, { data: answers }, { data: logins }, { data: orders }] = await Promise.all([
    supabase.from("schedule_tasks").select("*").eq("project_id", id).order("start_date").order("sort"),
    supabase.from("subs").select("id, name").order("name"),
    supabase.from("owner_schedule").select("*").eq("project_id", id),
    clientFeaturesOn(),
    supabase.from("task_date_answers").select("task_id, sub_id, start_date, end_date, can_make_it, note, by_office"),
    supabase.from("profiles").select("sub_id").eq("role", "sub"),
    supabase.from("todos").select("id, order_item, lead_weeks, needed_for_task_id, order_sub_id, due_date, done_at").eq("project_id", id).not("lead_weeks", "is", null).order("done_at", { ascending: false }),
  ]);
  const tasks = (rows ?? []) as Task[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const today = todayLocal();
  // What each sub said about their dates.
  const answerOf = new Map(((answers ?? []) as DateAnswer[]).map((a) => [a.task_id, a]));
  const hasLogin = new Set(((logins ?? []) as { sub_id: string | null }[]).map((p) => p.sub_id));
  const states = tasks.map((t) => answerState(t, answerOf.get(t.id), today)).filter((s) => s !== null);
  const said = { yes: states.filter((s) => s === "yes").length, no: states.filter((s) => s === "no").length };
  const taskName = new Map(tasks.map((t) => [t.id, t.name]));
  const progress = jobProgress(tasks);
  // The building owner only gets new dates when they're sent (Owner portal tab).
  const behind = clientsOn ? ownerBehind(ownerRows(tasks, (shares ?? []) as ShareRow[], today)).count : 0;
  const dated = tasks.filter(isDated);
  const undated = tasks.filter((t) => !isDated(t));
  const path = criticalPath(tasks);
  const slackText = (t: Task) => {
    if (t.status === "done") return null;
    if (path.critical.has(t.id)) return <div className="small crit-note">Critical path</div>;
    const n = path.slack.get(t.id);
    return n == null ? null : <div className="small muted">{n} day{n === 1 ? "" : "s"} of slack</div>;
  };
  const late = dated.filter((t) => t.status !== "done" && t.end_date < today);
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

  // Done tasks stay on the chart but leave the working list (they sit folded under it, to undo or fix one).
  const open = dated.filter((t) => t.status !== "done");
  const done = dated.filter((t) => t.status === "done");
  const taskTable = (list: typeof dated) => (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Task</th><th>Sub</th><th>Start<br />End</th><th>% done</th><th></th></tr></thead>
        <tbody>
          {list.map((t) => (
            <tr key={t.id} id={`task-${t.id}`} className={t.status === "done" ? "done-row" : ""}>
              <td>
                {t.name}
                {t.after_task_id && taskName.get(t.after_task_id) ? <div className="small muted">Starts after {taskName.get(t.after_task_id)}</div> : null}
                {slackText(t)}
                {t.notes ? <div className="small muted">{t.notes}</div> : null}
              </td>
              <td className="small">
                {t.sub_id ? subName.get(t.sub_id) : <span className="muted">No sub yet</span>}
                {(() => {
                  const a = answerOf.get(t.id);
                  const state = answerState(t, a, today);
                  return state && <SubDates projectId={id} id={t.id} start={t.start_date} end={t.end_date} state={state} note={a?.note ?? null} byOffice={a?.by_office ?? false} login={hasLogin.has(t.sub_id)} />;
                })()}
              </td>
              <td className="nowrap">
                <TaskDates key={`${t.id}-${t.start_date}-${t.end_date}`} projectId={id} id={t.id} start={t.start_date} end={t.end_date} />
              </td>
              <td>
                <TaskPercent projectId={id} id={t.id} name={t.name} percent={t.percent_complete} />
              </td>
              <td>
                <EditDetails>
                  <form action={saveTask} className="stack" style={{ minWidth: 240, marginTop: 6 }}>
                    {hidden(t.id)}
                    <input name="name" defaultValue={t.name} aria-label="Task" />
                    <label>Start<input name="start_date" type="date" defaultValue={t.start_date} /></label>
                    <label>End<input name="end_date" type="date" defaultValue={t.end_date} /></label>
                    <span className="small muted">Clear both dates to move it to Not scheduled yet.</span>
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
                </EditDetails>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
            <Link className="btn" href={`/schedule/history?job=${id}`}>History</Link>
          </div>
        ) : undefined}
      />
      {progress !== null && (
        <p className="small" style={{ margin: "0 0 0.5rem" }}>
          <strong>{progress}% complete</strong> <span className="muted">(each task&apos;s % done, weighted by how many days it runs)</span>
        </p>
      )}
      {states.length > 0 && (
        <p className="small" style={{ margin: "0 0 0.5rem" }}>
          <strong>Sub dates:</strong> {said.yes} of {states.length} confirmed
          {said.no > 0 && <span className="date-no"> · {said.no} can&apos;t make it</span>}
        </p>
      )}
      {behind > 0 && (
        <p className="notice">
          The owner hasn&apos;t been sent {behind} change{behind === 1 ? "" : "s"} to this schedule. <Link href={`/projects/${id}/owner#schedule`}>Look and update them</Link>
        </p>
      )}
      {late.length > 0 && <p className="error">{late.length} task{late.length > 1 ? "s are" : " is"} past the end date: {late.map((t) => t.name).join(", ")}.</p>}
      <div className="sched-wrap">
      <section className="card">
        {tasks.length === 0 ? <p className="muted">No tasks yet. Add the first one below.</p> : dated.length === 0 ? <p className="muted">No tasks with dates yet.</p> : (
          <>
            {path.finish && (
              <div className="sched-legend small" style={{ marginBottom: 6 }}>
                <span><strong>Finish: {date(path.finish)}</strong></span>
                {path.critical.size > 0 && <span><span className="swatch crit" />Red = critical path: any delay on these pushes back the finish</span>}
                <span className="muted">Slack = days a task can slip without moving the finish</span>
              </div>
            )}
            <Gantt jump tasks={dated.map((t) => ({ ...t, who: t.sub_id ? subName.get(t.sub_id) : null, critical: path.critical.has(t.id), slack: path.slack.get(t.id) ?? null }))} />
          </>
        )}
        {dated.length > 0 && (
          <>
            {open.length > 0 ? taskTable(open) : <p className="muted">Every task with dates is done.</p>}
            {done.length > 0 && (
              <details style={{ marginTop: "0.75rem" }}>
                <summary className="small">Done ({done.length})</summary>
                {taskTable(done)}
              </details>
            )}
          </>
        )}
      </section>
      <aside className="card sched-cal no-print"><MiniCalendar today={today} marks={taskMarks(tasks)} /></aside>
      </div>

      {undated.length > 0 && (
        <section className="card undated">
          <h2 style={{ marginTop: 0 }}>Not scheduled yet <span className="muted small" style={{ fontWeight: 400 }}>· {undated.length} task{undated.length > 1 ? "s" : ""} with no dates</span></h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Task</th><th>Waiting on</th><th>Sub</th><th>Days</th><th>Give it dates</th><th></th></tr></thead>
              <tbody>
                {undated.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <strong>{t.name}</strong>
                      {t.after_task_id && taskName.get(t.after_task_id) ? <div className="small muted">Starts after {taskName.get(t.after_task_id)}</div> : null}
                      {t.notes ? <div className="small muted">{t.notes}</div> : null}
                    </td>
                    <td>{t.waiting_on ? <span className="badge waiting">{t.waiting_on}</span> : <span className="muted small">Not set</span>}</td>
                    <td className="small">{t.sub_id ? subName.get(t.sub_id) : <span className="muted">No sub yet</span>}</td>
                    <td className="small">{t.planned_days ?? <span className="muted">?</span>}</td>
                    <td>
                      <form action={saveTask} className="row" style={{ gap: 6 }}>
                        {hidden(t.id)}
                        <input type="hidden" name="name" value={t.name} />
                        <input type="hidden" name="sub_id" value={t.sub_id ?? ""} />
                        <input type="hidden" name="after_task_id" value={t.after_task_id ?? ""} />
                        <input type="hidden" name="notes" value={t.notes ?? ""} />
                        <input type="hidden" name="waiting_on" value={t.waiting_on ?? ""} />
                        <input name="start_date" type="date" required aria-label="Start" />
                        <input name="days" type="number" min="1" defaultValue={t.planned_days ?? ""} placeholder="Days" style={{ width: 70 }} aria-label="Days" />
                        <button className="btn small primary">Schedule it</button>
                      </form>
                    </td>
                    <td>
                      <EditDetails>
                        <form action={saveTask} className="stack" style={{ minWidth: 240, marginTop: 6 }}>
                          {hidden(t.id)}
                          <input name="name" defaultValue={t.name} aria-label="Task" />
                          <label>Waiting on<input name="waiting_on" defaultValue={t.waiting_on ?? ""} placeholder="e.g. MEA supervisor approval" /></label>
                          <label>Days it will take<input name="days" type="number" min="1" defaultValue={t.planned_days ?? ""} /></label>
                          {subSelect(t.sub_id)}
                          {afterSelect(t)}
                          <input name="notes" defaultValue={t.notes ?? ""} placeholder="Notes" />
                          <button className="btn small primary">Save</button>
                        </form>
                        <form action={deleteTask}>{hidden(t.id)}<button className="btn small danger">Delete</button></form>
                      </EditDetails>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted" style={{ margin: 0 }}>These stay off the chart and calendar until they get a start date. Tasks set to start after one of these get their dates automatically when it does.</p>
        </section>
      )}

      {(tasks.length > 0 || (orders ?? []).length > 0) && (
        <OrderAhead
          projectId={id}
          today={today}
          tasks={tasks.map((t) => ({ id: t.id, name: t.name, start_date: t.start_date, done: t.status === "done" }))}
          subs={(subs ?? []).map((s) => ({ id: s.id as string, name: s.name as string }))}
          orders={(orders ?? []).map((o) => ({
            id: o.id as string, item: o.order_item as string, weeks: Number(o.lead_weeks), taskId: o.needed_for_task_id as string | null,
            subId: o.order_sub_id as string | null, orderBy: o.due_date as string | null, orderedOn: o.done_at ? localDate(o.done_at as string) : null,
          }))}
        />
      )}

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
          <label>Waiting on, if no dates yet<input name="waiting_on" placeholder="e.g. MEA supervisor approval" /></label>
          <label>Sub{subSelect()}</label>
          <p className="small muted" style={{ margin: 0 }}>No dates yet? Leave Start and End blank. The task goes on the Not scheduled yet list until you give it a start date. Leave Start blank and pick Starts after to begin the day after that task.</p>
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
