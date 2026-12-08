import Link from "next/link";
import { requireSub } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { Gantt } from "@/components/Gantt";
import { MiniCalendar } from "@/components/MiniCalendar";
import { taskMarks } from "@/lib/calendar-marks";
import { jobProgress } from "@/lib/schedule";

export const metadata = { title: "Job schedule" };
// Always read the schedule fresh: it changes whenever the office moves a date.
export const dynamic = "force-dynamic";

type Row = {
  project_id: string;
  project_name: string;
  project_address: string | null;
  task_id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  status: string;
  percent_complete: number;
  trade: string | null;
  mine: boolean;
};

/** The live schedule of every job this sub is on. Read-only. Their own work is in gold. */
export default async function SubSchedulePage() {
  await requireSub();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("sub_schedule");
  const rows = ((data as Row[] | null) ?? []);
  const today = todayLocal();
  const jobs = new Map<string, { name: string; address: string | null; tasks: Row[] }>();
  for (const r of rows) {
    const j = jobs.get(r.project_id) ?? { name: r.project_name, address: r.project_address, tasks: [] };
    j.tasks.push(r);
    jobs.set(r.project_id, j);
  }
  const mine = rows.filter((r) => r.mine && r.status !== "done");
  const next = mine.filter((r) => r.start_date && r.end_date && r.end_date >= today).sort((a, b) => (a.start_date ?? "").localeCompare(b.start_date ?? ""));
  const mineUndated = mine.filter((r) => !r.start_date);

  return (
    <>
      <div className="crumbs"><Link href="/sub">My work</Link></div>
      <h1>Job schedule</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        This is the current schedule, straight from the office. When a date moves, it moves here too. Your work is in gold.
      </p>
      {error && <p className="error">{error.message}</p>}

      {jobs.size === 0 ? (
        <section className="card"><p className="muted" style={{ margin: 0 }}>No jobs on your schedule yet. Once you have a contract or dates on a job, the schedule shows up here.</p></section>
      ) : (
        <div className="sched-wrap">
          <div className="stack">
            {next.length > 0 && (
              <section className="card">
                <h2 style={{ marginTop: 0 }}>Your next dates</h2>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {next.slice(0, 8).map((t) => (
                    <li key={t.task_id}>
                      <strong>{t.name}</strong>, {jobs.get(t.project_id)?.name}: {date(t.start_date)} to {date(t.end_date)}
                      {t.start_date && t.start_date <= today ? <span className="badge active" style={{ marginLeft: 6 }}>Now</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {mineUndated.length > 0 && (
              <section className="card">
                <h2 style={{ marginTop: 0 }}>Coming up, dates to be set</h2>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {mineUndated.map((t) => (
                    <li key={t.task_id}><strong>{t.name}</strong>, {jobs.get(t.project_id)?.name}</li>
                  ))}
                </ul>
                <p className="small muted" style={{ marginBottom: 0 }}>The office will set these dates soon. They show up here as soon as they do.</p>
              </section>
            )}
            {[...jobs.entries()].map(([id, j]) => {
              const progress = jobProgress(j.tasks);
              return (
                <section key={id} className="card">
                  <h2 style={{ marginTop: 0, marginBottom: 2 }}>{j.name}</h2>
                  <div className="small muted" style={{ marginBottom: 8 }}>
                    {j.address ? `${j.address} · ` : ""}
                    {progress !== null ? `${progress}% complete` : ""}
                  </div>
                  <div className="sched-legend small muted" style={{ marginBottom: 6 }}>
                    <span><span className="swatch" style={{ background: "var(--accent)" }} />Your work</span>
                    <span><span className="swatch" style={{ background: "#cfccc0" }} />Other trades</span>
                    <span><span className="swatch" style={{ background: "var(--good)" }} />Done</span>
                  </div>
                  <Gantt
                    tasks={j.tasks.map((t) => ({
                      id: t.task_id,
                      name: t.name,
                      start_date: t.start_date,
                      end_date: t.end_date,
                      status: t.status,
                      percent_complete: t.percent_complete,
                      who: t.mine ? null : t.trade,
                      mine: t.mine,
                    }))}
                  />
                  {j.tasks.length > 0 && (
                    <details>
                      <summary className="small">List view</summary>
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>Work</th><th>Start</th><th>Finish</th><th>% done</th></tr></thead>
                          <tbody>
                            {j.tasks.map((t) => (
                              <tr key={t.task_id} style={t.mine ? { fontWeight: 700 } : undefined}>
                                <td>{t.mine ? "You: " : ""}{t.name}{!t.mine && t.trade ? <span className="muted"> · {t.trade}</span> : null}</td>
                                <td className="nowrap">{t.start_date ? date(t.start_date) : <span className="muted">To be set</span>}</td>
                                <td className="nowrap">{t.end_date ? date(t.end_date) : ""}</td>
                                <td>{t.status === "done" ? 100 : t.percent_complete}%</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  )}
                </section>
              );
            })}
          </div>
          <aside className="card">
            <MiniCalendar today={today} marks={taskMarks(mine)} />
          </aside>
        </div>
      )}
    </>
  );
}
