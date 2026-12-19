import { createClient } from "@/lib/supabase/server";
import { date } from "@/lib/format";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { taskPercent } from "@/lib/schedule";

export const metadata = { title: "Schedule" };

export default async function PortalSchedule() {
  const supabase = await createClient();
  const jobs = await loadOwnerJobs(supabase);
  return (
    <>
      <h1>Schedule</h1>
      {jobs.map((j) => (
        <section key={j.id} className="card stack">
          <h2 style={{ margin: 0 }}>{j.name}</h2>
          {j.progress != null ? (
            <>
              <div className="owner-progress" role="img" aria-label={`${j.progress}% complete`}>
                <div style={{ width: `${j.progress}%` }} />
              </div>
              <div className="small muted">{j.progress}% complete{j.finish ? ` · finish expected ${date(j.finish)}` : ""}</div>
            </>
          ) : null}
          {j.tasks.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>The schedule isn&apos;t set up yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Work</th><th>Dates</th><th className="right">Done</th></tr>
                </thead>
                <tbody>
                  {j.tasks.map((t) => (
                    <tr key={t.id} className={t.status === "done" ? "muted" : undefined}>
                      <td>{t.name}</td>
                      <td className="nowrap">{t.start_date ? `${date(t.start_date)} to ${date(t.end_date)}` : "Dates to be set"}</td>
                      <td className="right">{t.status === "done" ? "Done" : `${taskPercent(t)}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="small muted" style={{ margin: 0 }}>Dates can move with weather and deliveries. Your builder keeps this up to date.</p>
        </section>
      ))}
    </>
  );
}
