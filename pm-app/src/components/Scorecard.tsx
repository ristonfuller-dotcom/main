import Link from "next/link";
import { money } from "@/lib/format";
import type { Scorecard } from "@/lib/scorecard";

export function Grade({ s, small }: { s: Pick<Scorecard, "grade" | "score">; small?: boolean }) {
  if (!s.grade) return <span className={`grade none${small ? " small" : ""}`} title="Not enough history yet">—</span>;
  return (
    <span className={`grade g-${s.grade}${small ? " small" : ""}`} title={`${s.score} out of 100`}>
      {s.grade}
    </span>
  );
}

const pct = (f: number | null) => (f == null ? "—" : `${Math.round(f * 100)}%`);

/** The scorecard box at the top of a sub's page. */
export function ScorecardCard({ s, jobName }: { s: Scorecard; jobName: Map<string, string> }) {
  return (
    <section className="card stack">
      <div className="row" style={{ alignItems: "center", gap: "0.75rem" }}>
        <Grade s={s} />
        <div>
          <h2 style={{ margin: 0 }}>Scorecard</h2>
          <div className="small muted">
            {s.score != null ? `${s.score} out of 100, ` : "Not enough history for a grade yet. "}
            from their bids, contracts, schedule and paperwork in the app. <Link href="/subs/scorecard">Compare {s.trade} subs</Link>
          </div>
        </div>
      </div>

      <div className="score-parts">
        {s.parts.map((p) => (
          <div key={p.key} className="score-part">
            <strong className="small">{p.label}</strong>
            <span className="small" style={{ fontVariantNumeric: "tabular-nums" }}>{p.score}</span>
            <div className="progress"><span className={p.score >= 80 ? "" : p.score >= 60 ? "mid" : "low"} style={{ width: `${p.score}%` }} /></div>
            <div className="why small muted">{p.why}</div>
          </div>
        ))}
      </div>

      <div className="stats">
        <div className="stat"><div className="label">Invited</div><div className="value">{s.invited}</div></div>
        <div className="stat"><div className="label">Bids sent</div><div className="value">{s.bids}</div></div>
        <div className="stat"><div className="label">Bid rate</div><div className="value">{pct(s.bidRate)}</div></div>
        <div className="stat"><div className="label">Win rate</div><div className="value">{pct(s.winRate)}</div></div>
        <div className="stat"><div className="label">Days to bid</div><div className="value">{s.daysToBid == null ? "—" : Math.round(s.daysToBid)}</div></div>
        <div className="stat"><div className="label">Final vs bid</div><div className="value">{s.growth == null ? "—" : `${s.growth >= 0 ? "+" : ""}${pct(s.growth)}`}</div></div>
        <div className="stat"><div className="label">On time</div><div className="value">{s.finishedTasks ? `${s.onTime}/${s.finishedTasks}` : "—"}</div></div>
      </div>

      {(s.ghosted > 0 || s.saidNo > 0 || s.openInvites > 0 || s.lateNow > 0 || s.billedOver > 0 || s.rejectedInvoices > 0) && (
        <ul className="small" style={{ margin: 0, paddingLeft: "1.2rem" }}>
          {s.openInvites > 0 && <li>{s.openInvites} invite{s.openInvites === 1 ? "" : "s"} still open.</li>}
          {s.saidNo > 0 && <li>Said no to {s.saidNo} invite{s.saidNo === 1 ? "" : "s"}.</li>}
          {s.ghosted > 0 && <li className="late">Never answered {s.ghosted} invite{s.ghosted === 1 ? "" : "s"}.</li>}
          {s.lateNow > 0 && <li className="late">{s.lateNow} schedule task{s.lateNow === 1 ? " is" : "s are"} past the end date and not done.</li>}
          {s.billedOver > 0 && <li className="late">Billed {money(s.billedOver)} more than their contracts.</li>}
          {s.rejectedInvoices > 0 && <li>{s.rejectedInvoices} of {s.invoices} invoices rejected.</li>}
        </ul>
      )}

      {s.contracts.length > 0 && (
        <details>
          <summary className="small">Bid vs final cost, by contract</summary>
          <div className="table-wrap" style={{ marginTop: 6 }}>
            <table>
              <thead>
                <tr><th>Job</th><th>Work</th><th className="right">Bid</th><th className="right">Change orders</th><th className="right">Contract now</th><th className="right">Billed</th><th className="right">Change</th></tr>
              </thead>
              <tbody>
                {s.contracts.map((c) => {
                  const final = Math.max(c.current, c.billed);
                  const g = c.bid > 0 ? final / c.bid - 1 : null;
                  return (
                    <tr key={c.id}>
                      <td>{jobName.get(c.project_id) ?? "—"}</td>
                      <td>{c.title}</td>
                      <td className="right">{money(c.bid)}</td>
                      <td className="right">{c.changeOrders ? `${c.changeOrders} · ${money(c.changeOrderTotal)}` : "—"}</td>
                      <td className="right">{money(c.current)}</td>
                      <td className={`right${c.over > 0 ? " late" : ""}`}>{money(c.billed)}</td>
                      <td className={`right${g != null && g > 0.05 ? " late" : ""}`}>{g == null ? "—" : `${g >= 0 ? "+" : ""}${pct(g)}`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
