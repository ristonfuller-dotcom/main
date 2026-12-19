import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { loadOwnerJobs, runningTotals } from "@/lib/owner-portal";
import { clientAskForChange } from "../actions";

export const metadata = { title: "Change orders" };

const BADGE: Record<string, [string, string]> = {
  sent: ["sent", "Needs your approval"],
  approved: ["signed", "Approved"],
  declined: ["declined", "Declined"],
  void: ["done", "Cancelled"],
};

export default async function PortalChangeOrders({ searchParams }: { searchParams: Promise<{ ask?: string; asked?: string; error?: string }> }) {
  const { ask, asked, error } = await searchParams;
  const supabase = await createClient();
  const jobs = await loadOwnerJobs(supabase);
  return (
    <>
      <h1>Change orders</h1>
      {error && <p className="error">{error}</p>}
      {asked && <p className="success">Thanks, your builder has your request. If it changes the price or schedule, you&apos;ll get a change order to approve here.</p>}
      {jobs.map((j) => {
        const run = runningTotals(j.money.original, j.cos);
        return (
          <section key={j.id} className="card stack">
            <h2 style={{ margin: 0 }}>{j.name}</h2>
            {j.cos.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>No change orders yet.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Change order</th>
                      <th className="right">Change</th>
                      <th className="right">Contract after</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {j.money.original != null ? (
                      <tr className="muted">
                        <td>Original contract</td>
                        <td />
                        <td className="right">{money(j.money.original)}</td>
                        <td />
                      </tr>
                    ) : null}
                    {j.cos.map((c) => {
                      const [cls, label] = BADGE[c.status] ?? ["done", c.status];
                      const r = run.get(c.id);
                      return (
                        <tr key={c.id}>
                          <td>
                            <Link href={`/portal/change-orders/${c.id}`}>#{c.number} {c.title}</Link>
                            <div className="small muted">{c.status === "approved" ? `Approved ${date(c.approved_at)}` : `Sent ${date(c.sent_at)}`}</div>
                          </td>
                          <td className="right nowrap">{c.price_change >= 0 ? "+" : ""}{money(c.price_change)}{c.days_change ? <div className="small muted">{c.days_change > 0 ? "+" : ""}{c.days_change} days</div> : null}</td>
                          <td className="right">{c.status === "approved" || c.status === "sent" ? money(r?.after) : "—"}</td>
                          <td><span className={`badge ${cls}`}>{label}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {j.money.current != null ? (
              <p style={{ margin: 0 }}>
                <strong>Contract today: {money(j.money.current)}</strong>
                {j.money.pendingCount ? <span className="small muted"> · {money(j.money.pending)} more waiting on your approval</span> : null}
              </p>
            ) : null}
            {j.requests.length ? (
              <>
                <h3 style={{ marginBottom: 0 }}>You asked for</h3>
                <table>
                  <tbody>
                    {j.requests.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.title}
                          <div className="small muted">{date(r.created_at)}{r.staff_note ? ` · Answer: ${r.staff_note}` : ""}</div>
                        </td>
                        <td className="right">
                          <span className={`badge ${r.status === "open" ? "open" : "signed"}`}>
                            {r.status === "open" ? "With your builder" : r.change_order_id ? "Being priced" : "Answered"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : null}
          </section>
        );
      })}
      {jobs.length ? (
        <form action={clientAskForChange} className="card stack" id="ask">
          <h2 style={{ margin: 0 }}>Ask for a change</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Want something added, removed or done differently? Tell your builder here. They&apos;ll price it and send you a change order to approve
            before any changed work starts.
          </p>
          {jobs.length > 1 ? (
            <label>
              Job
              <select name="project_id" defaultValue={ask ?? jobs[0].id}>
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>{j.name}</option>
                ))}
              </select>
            </label>
          ) : (
            <input type="hidden" name="project_id" value={jobs[0].id} />
          )}
          <label>
            What would you like? (a few words)
            <input name="title" required placeholder="e.g. Heated garage floor" />
          </label>
          <label>
            Details (optional)
            <textarea name="details" rows={3} />
          </label>
          <div>
            <button className="btn primary">Send to my builder</button>
          </div>
        </form>
      ) : null}
    </>
  );
}
