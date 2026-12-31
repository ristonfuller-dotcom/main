import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, localDate } from "@/lib/format";
import { loadOwnerJobs, type OwnerJob, type OwnerRequest } from "@/lib/owner-portal";
import { clientAsk } from "../actions";

export const metadata = { title: "Questions and changes" };

/** Where an ask stands, in the owner's words. */
function standing(r: OwnerRequest, j: OwnerJob): { cls: string; text: string; href?: string } {
  if (r.status === "open") return { cls: "open", text: "With your builder" };
  if (r.change_order_id) {
    // The change order only shows up here once it has been sent.
    const co = j.cos.find((c) => c.id === r.change_order_id);
    return co ? { cls: "signed", text: `See change order #${co.number}`, href: `/portal/change-orders/${co.id}` } : { cls: "open", text: "Being priced" };
  }
  return { cls: "signed", text: r.staff_note ? "Answered" : "Closed" };
}

export default async function PortalAsk({ searchParams }: { searchParams: Promise<{ job?: string; kind?: string; asked?: string; error?: string }> }) {
  const { job, kind, asked, error } = await searchParams;
  const jobs = await loadOwnerJobs(await createClient());
  const asks = jobs.flatMap((j) => j.requests.map((r) => ({ r, j })));
  return (
    <>
      <h1>Questions and changes</h1>
      {error && <p className="error">{error}</p>}
      {asked && (
        <p className="success">
          {asked === "change"
            ? "Sent. If it changes the price or the schedule, you'll get a change order to sign before that work starts. Once the work has started, it can't be changed."
            : "Sent. Your answer will show up here."}
        </p>
      )}
      {jobs.length ? (
        <form action={clientAsk} className="card stack">
          <h2 style={{ margin: 0 }}>Ask your builder</h2>
          {jobs.length > 1 ? (
            <label>
              Job
              <select name="project_id" defaultValue={jobs.some((j) => j.id === job) ? job : jobs[0].id}>
                {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
              </select>
            </label>
          ) : (
            <input type="hidden" name="project_id" value={jobs[0].id} />
          )}
          <fieldset className="owner-kind">
            <legend className="small muted">What is it?</legend>
            <label className="check"><input type="radio" name="kind" value="question" defaultChecked={kind !== "change"} /> A question</label>
            <label className="check"><input type="radio" name="kind" value="change" defaultChecked={kind === "change"} /> A change I&apos;d like</label>
          </fieldset>
          <label>
            In a few words
            <input name="title" required maxLength={200} placeholder="e.g. Can the garage floor be heated?" />
          </label>
          <label>
            Details (optional)
            <textarea name="details" rows={3} maxLength={4000} />
          </label>
          <div><button className="btn primary">Send to my builder</button></div>
        </form>
      ) : (
        <p className="muted">Nothing here yet.</p>
      )}
      {asks.length ? (
        <section className="card stack">
          <h2 style={{ margin: 0 }}>What you&apos;ve asked</h2>
          {asks.map(({ r, j }) => {
            const s = standing(r, j);
            return (
              <div key={r.id} className="stack owner-ask">
                <div className="row">
                  <strong>{r.title}</strong>
                  <span className="spacer" />
                  {s.href ? <Link href={s.href}>{s.text}</Link> : <span className={`badge ${s.cls}`}>{s.text}</span>}
                </div>
                <div className="small muted">{jobs.length > 1 ? `${j.name} · ` : ""}{date(localDate(r.created_at))}</div>
                {r.details ? <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{r.details}</p> : null}
                {r.staff_note ? <p className="owner-answer"><strong>Answer:</strong> {r.staff_note}</p> : null}
              </div>
            );
          })}
        </section>
      ) : null}
    </>
  );
}
