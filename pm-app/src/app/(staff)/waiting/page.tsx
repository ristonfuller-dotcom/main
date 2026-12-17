import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { shortDue, sortWaiting, waitingState, type WaitingItem } from "@/lib/waiting";
import { WaitingFields } from "./WaitingFields";
import { addWaiting, setWaitingDone } from "./actions";

export const metadata = { title: "Waiting on" };

type Item = WaitingItem & { done_by_name: string | null };

export default async function WaitingPage({ searchParams }: { searchParams: Promise<{ error?: string; who?: string; job?: string }> }) {
  const me = await requireStaff();
  const { error, who, job } = await searchParams;
  const supabase = await createClient();
  const [{ data: rows }, { data: profiles }, { data: projects }] = await Promise.all([
    supabase.from("waiting_items").select("*").order("created_at"),
    supabase.from("profiles").select("id, email, full_name, role").in("role", ["owner", "crew"]),
    supabase.from("projects").select("id, name, status").order("name"),
  ]);
  const people = ((profiles ?? []) as { id: string; email: string; full_name: string | null }[]).map((p) => ({ id: p.id, name: p.full_name || p.email }));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const allJobs = (projects ?? []) as { id: string; name: string; status: string }[];
  const jobName = new Map(allJobs.map((j) => [j.id, j.name]));
  const pickJobs = allJobs.filter((j) => j.status !== "done" && j.status !== "lost");
  const today = todayLocal();
  const in3 = todayLocal(3);

  let items = (rows ?? []) as Item[];
  if (who === "me") items = items.filter((i) => i.owner_id === me.id);
  if (job) items = items.filter((i) => i.project_id === job);
  const open = sortWaiting(items.filter((i) => !i.done_at));
  const done = items.filter((i) => i.done_at).sort((a, b) => b.done_at!.localeCompare(a.done_at!)).slice(0, 50);
  const lateN = open.filter((i) => waitingState(i.due_date, today, in3) === "late").length;
  const filterQs = (w?: string) => {
    const p = new URLSearchParams();
    if (w) p.set("who", w);
    if (job) p.set("job", job);
    const s = p.toString();
    return `/waiting${s ? `?${s}` : ""}`;
  };
  const here = filterQs(who);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Waiting on</h1>
          <div className="muted small">
            Things an agency, bank, engineer or anyone outside needs from us (or we need from them). Each has one owner and a due date.
            The owner gets an email when it&apos;s handed to them, the day before it&apos;s due, and every morning it&apos;s late.
          </div>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="row" style={{ marginBottom: "0.75rem" }}>
        <Link href={filterQs()} className={`btn small${who !== "me" ? " primary" : ""}`}>Everyone</Link>
        <Link href={filterQs("me")} className={`btn small${who === "me" ? " primary" : ""}`}>Mine</Link>
        {job && <span className="small muted">Job: {jobName.get(job)} · <Link href={who ? `/waiting?who=${who}` : "/waiting"}>all jobs</Link></span>}
        {lateN > 0 && <span className="late small">{lateN} late</span>}
      </div>

      <section className="card table-wrap">
        {open.length === 0 ? <p className="muted">Nothing open. Add one below when something comes in that someone has to act on.</p> : (
          <table>
            <thead><tr><th></th><th>When</th><th>What&apos;s needed</th><th>Owner</th><th>Who needs it</th><th>Job</th></tr></thead>
            <tbody>
              {open.map((i) => {
                const st = waitingState(i.due_date, today, in3);
                return (
                  <tr key={i.id}>
                    <td>
                      <form action={setWaitingDone}>
                        <input type="hidden" name="id" value={i.id} /><input type="hidden" name="done" value="1" /><input type="hidden" name="back" value={here} />
                        <button className="tick" aria-label="Done" title="Done">✓</button>
                      </form>
                    </td>
                    <td className={`small nowrap${st === "late" || st === "today" ? " late" : ""}`}>{shortDue(i.due_date, today)}</td>
                    <td><Link href={`/waiting/${i.id}`}>{i.title}</Link></td>
                    <td className={i.owner_id ? "" : "late"}>{i.owner_id ? personName.get(i.owner_id) ?? "?" : "Nobody"}</td>
                    <td className="small">{i.waiting_for ?? "—"}</td>
                    <td className="small">{i.project_id ? <Link href={`/projects/${i.project_id}`}>{jobName.get(i.project_id)}</Link> : "General"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <h2>Add one</h2>
      <form action={addWaiting} className="card stack">
        <input type="hidden" name="back" value={here} />
        <WaitingFields people={people} jobs={pickJobs} defaultOwner={me.id} defaultJob={job} />
        <div className="row"><button className="btn primary">Add</button><span className="small muted">If you pick someone else as owner, they get an email with everything above.</span></div>
      </form>

      {done.length > 0 && (
        <details style={{ marginTop: "1rem" }}>
          <summary>Done ({done.length})</summary>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Done</th><th>What</th><th>By</th><th>Job</th></tr></thead>
              <tbody>
                {done.map((i) => (
                  <tr key={i.id} className="done-row">
                    <td className="small nowrap">{date(i.done_at)}</td>
                    <td><Link href={`/waiting/${i.id}`}>{i.title}</Link></td>
                    <td className="small">{i.done_by_name ?? ""}</td>
                    <td className="small">{i.project_id ? jobName.get(i.project_id) : "General"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </details>
      )}
    </>
  );
}
