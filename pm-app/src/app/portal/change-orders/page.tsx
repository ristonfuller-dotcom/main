import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { canSign, loadOwnerJobs, runningTotals } from "@/lib/owner-portal";

export const metadata = { title: "Change orders" };

const BADGE: Record<string, [string, string]> = {
  sent: ["sent", "Needs your approval"],
  approved: ["signed", "Approved"],
  declined: ["declined", "Declined"],
  void: ["done", "Cancelled"],
};

export default async function PortalChangeOrders() {
  const supabase = await createClient();
  const jobs = await loadOwnerJobs(supabase);
  return (
    <>
      <div className="page-head">
        <h1>Change orders</h1>
        {jobs.length ? <Link className="btn" href="/portal/ask?kind=change">Ask for a change</Link> : null}
      </div>
      <p className="small muted">A change has to be signed before that work starts. Once the work has started, it can&apos;t be changed.</p>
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
                      const [cls, label] = c.status === "sent" && !canSign(c) ? ["done", "Too late, work started"] : (BADGE[c.status] ?? ["done", c.status]);
                      const r = run.get(c.id);
                      return (
                        <tr key={c.id}>
                          <td>
                            <Link href={`/portal/change-orders/${c.id}`}>#{c.number} {c.title}</Link>
                            <div className="small muted">{c.status === "approved" ? `Approved ${date(c.approved_at)}` : `Sent ${date(c.sent_at)}`}</div>
                          </td>
                          <td className="right nowrap">{c.price_change >= 0 ? "+" : ""}{money(c.price_change)}{c.days_change ? <div className="small muted">{c.days_change > 0 ? "+" : ""}{c.days_change} days</div> : null}</td>
                          <td className="right">{c.status === "approved" || canSign(c) ? money(r?.after) : "—"}</td>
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
          </section>
        );
      })}
    </>
  );
}
