import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { money, todayLocal } from "@/lib/format";
import { benchByTrade, loadScorecardData, scorecards, WEIGHTS } from "@/lib/scorecard";
import { Grade } from "@/components/Scorecard";

export const metadata = { title: "Sub scorecard" };

const pct = (f: number | null) => (f == null ? "—" : `${Math.round(f * 100)}%`);

export default async function ScorecardPage({ searchParams }: { searchParams: Promise<{ trade?: string }> }) {
  const { trade: only } = await searchParams;
  const supabase = await createClient();
  const data = await loadScorecardData(supabase);
  const { trades, noSubs } = benchByTrade(scorecards(data, todayLocal(), todayLocal(30)));
  const shown = only ? trades.filter((t) => t.trade === only) : trades;

  return (
    <>
      <div className="crumbs">
        <Link href="/subs">Subs</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>Sub scorecard</h1>
          <div className="small muted">
            Your subs ranked by trade, best first. Worked out from what&apos;s already in the app: bid invites, bids,
            contracts, change orders, the schedule and paperwork. Nothing to fill in.
          </div>
        </div>
      </div>

      {trades.length > 1 && (
        <div className="row small" style={{ flexWrap: "wrap", gap: 6, marginBottom: "0.75rem" }}>
          <Link className={`btn small${!only ? " primary" : ""}`} href="/subs/scorecard">All trades</Link>
          {trades.map((t) => (
            <Link key={t.trade} className={`btn small${only === t.trade ? " primary" : ""}`} href={`/subs/scorecard?trade=${encodeURIComponent(t.trade)}`}>
              {t.trade} ({t.subs.length})
            </Link>
          ))}
        </div>
      )}

      {shown.length === 0 && <p className="muted">No subs yet. <Link href="/subs">Add your subs</Link> with their trade.</p>}

      {shown.map((t) => (
        <section key={t.trade} className="card stack" style={{ marginBottom: "1rem" }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <h2 style={{ margin: 0 }}>{t.trade}</h2>
            <span className="small muted">
              {t.subs.length} sub{t.subs.length === 1 ? "" : "s"} · {t.activeBidders} ha{t.activeBidders === 1 ? "s" : "ve"} sent a price
            </span>
          </div>
          {t.warning && <p className="notice" style={{ margin: 0 }}>{t.warning}</p>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Grade</th>
                  <th>Sub</th>
                  <th className="right">Bid on</th>
                  <th className="right">Days to bid</th>
                  <th className="right">Won</th>
                  <th className="right">vs low bid</th>
                  <th className="right">Final vs bid</th>
                  <th className="right">On time</th>
                  <th>Paperwork</th>
                </tr>
              </thead>
              <tbody>
                {t.subs.map((s, i) => (
                  <tr key={s.sub.id}>
                    <td className="muted">{s.score != null ? i + 1 : ""}</td>
                    <td><Grade s={s} small /></td>
                    <td>
                      <Link href={`/subs/${s.sub.id}`}>{s.sub.name}</Link>
                      {s.ghosted > 0 && <div className="small late">No answer on {s.ghosted}</div>}
                      {s.lateNow > 0 && <div className="small late">{s.lateNow} late task{s.lateNow === 1 ? "" : "s"} now</div>}
                    </td>
                    <td className="right">{s.invited ? `${s.bids} of ${s.invited}` : s.bids || "—"}</td>
                    <td className="right">{s.daysToBid == null ? "—" : Math.round(s.daysToBid)}</td>
                    <td className="right">
                      {s.decidedBids ? `${s.wins} of ${s.decidedBids}` : "—"}
                      {s.currentTotal > 0 && <div className="small muted">{money(s.currentTotal)}</div>}
                    </td>
                    <td className="right">{s.vsLow == null ? "—" : s.vsLow <= 0.0005 ? "Low" : `+${pct(s.vsLow)}`}</td>
                    <td className={`right${s.growth != null && s.growth > 0.05 ? " late" : ""}`}>
                      {s.growth == null ? "—" : `${s.growth >= 0 ? "+" : ""}${pct(s.growth)}`}
                      {s.changeOrders > 0 && <div className="small muted">{s.changeOrders} CO{s.changeOrders === 1 ? "" : "s"}</div>}
                    </td>
                    <td className="right">{s.finishedTasks ? `${s.onTime} of ${s.finishedTasks}` : "—"}</td>
                    <td>
                      <span className={`badge ${s.paperwork === "good" ? "signed" : s.paperwork === "expiring" ? "punch_list" : "declined"}`}>
                        {s.paperwork === "good" ? "Good" : s.paperwork === "expiring" ? "Expiring" : "Missing"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {!only && noSubs.length > 0 && (
        <p className="small muted">No subs yet for: {noSubs.join(", ")}.</p>
      )}

      <details className="card small">
        <summary>How the grade works</summary>
        <ul style={{ marginBottom: 0 }}>
          <li><strong>Shows up ({WEIGHTS.shows_up}%)</strong>: share of invites they sent a price on. A quick &ldquo;no thanks&rdquo; counts half; never answering counts zero.</li>
          <li><strong>Price ({WEIGHTS.price}%)</strong>: how far above the low bid they usually are, on packages with 2 or more bids. Low bid = 100, 20% over = 0.</li>
          <li><strong>Holds price ({WEIGHTS.holds_price}%)</strong>: what their contracts ended up at (with change orders, or what they billed if more) against the bid. On the bid = 100, 25% over = 0. Change orders count even when you asked for the extra work, since the app can&apos;t tell who caused one.</li>
          <li><strong>On time ({WEIGHTS.on_time}%)</strong>: each finished schedule task against its original end date. On time = 100, 5 points off per day late, 20+ days late = 0.</li>
          <li><strong>Paperwork ({WEIGHTS.paperwork}%)</strong>: insurance, workers comp and W-9 all good = 100, something expiring in 30 days = 70, missing or expired = 0.</li>
          <li>A sub needs history in at least two parts (besides paperwork) to get a grade. Parts with no history yet are left out, not counted as zero. A 90+ = A, 80s = B, 70s = C, 60s = D, under 60 = F.</li>
        </ul>
      </details>
    </>
  );
}
