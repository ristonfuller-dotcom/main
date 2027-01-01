import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, localDate } from "@/lib/format";

export const metadata = { title: "Done items" };

type Done = { id: string; project_id: string | null; kind: string; title: string; location: string | null; done_at: string; done_by_name: string | null; created_at: string };

/** Everything ever checked off, newest first, to look back on when planning the next job. */
export default async function DoneItemsPage({ searchParams }: { searchParams: Promise<{ job?: string; q?: string }> }) {
  await requireStaff();
  const { job = "", q = "" } = await searchParams;
  const supabase = await createClient();
  let query = supabase.from("todos").select("id, project_id, kind, title, location, done_at, done_by_name, created_at").gte("done_at", "2000-01-01T00:00:00Z").order("done_at", { ascending: false }).limit(5000);
  if (job === "none") query = query.is("project_id", null);
  else if (job) query = query.eq("project_id", job);
  const [items, projects] = await Promise.all([query, supabase.from("projects").select("id, name").order("name")]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = (items.data ?? []) as Done[];
  const rows = all.filter((t) => words.every((w) => `${t.title} ${t.location ?? ""}`.toLowerCase().includes(w)));
  const jobs = (projects.data ?? []) as { id: string; name: string }[];
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));

  // Group by the month it was finished, so it reads like a logbook.
  const months = new Map<string, Done[]>();
  for (const r of rows) {
    const m = new Date(`${localDate(r.done_at)}T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
    months.set(m, [...(months.get(m) ?? []), r]);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Done items</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>Everything checked off your list, kept for planning future jobs. <Link href="/today">Back to Today</Link></p>
        </div>
      </div>

      <form className="card row" method="get">
        <select name="job" defaultValue={job} aria-label="Job">
          <option value="">All jobs</option>
          <option value="none">General (no job)</option>
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
        </select>
        <input name="q" defaultValue={q} placeholder="Search, e.g. inspector" aria-label="Search" style={{ flex: "1 1 200px" }} />
        <button className="btn primary">Show</button>
      </form>

      {rows.length === 0 ? <p className="muted">Nothing checked off yet{job || q ? " that matches" : ""}.</p> : [...months].map(([m, list]) => (
        <section key={m} className="card table-wrap" style={{ marginTop: "0.75rem" }}>
          <h2 style={{ marginTop: 0 }}>{m} <span className="small muted">{list.length}</span></h2>
          <table>
            <thead><tr><th>Done</th><th>Item</th><th>Job</th><th>Added</th></tr></thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id}>
                  <td className="nowrap small">{date(localDate(t.done_at))}{t.done_by_name ? <div className="muted">{t.done_by_name}</div> : null}</td>
                  <td>{t.kind === "punch" && <span className="small muted">Punch: </span>}{t.kind === "warranty" && <span className="small muted">Warranty: </span>}{t.title}{t.location ? <span className="small muted"> · {t.location}</span> : null}</td>
                  <td className="small">{t.project_id ? <Link href={`/projects/${t.project_id}/${t.kind === "warranty" ? "warranty" : "todos?show=all"}`}>{jobName.get(t.project_id) ?? "Job"}</Link> : <span className="muted">General</span>}</td>
                  <td className="nowrap small muted">{date(localDate(t.created_at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {all.length === 5000 && <p className="small muted">Showing the latest 5,000. Pick a job to see older ones.</p>}
    </>
  );
}
