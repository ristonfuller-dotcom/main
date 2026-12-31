import Link from "next/link";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL } from "@/lib/subs";
import { loadPortal, whenText } from "@/lib/sub-portal";
import { PaperworkRule } from "@/components/PaperworkBanner";

export const metadata = { title: "Bids" };

/** Every bid package this sub was asked to price, newest due date first. */
export default async function SubBidsPage() {
  const p = await loadPortal();
  const rows = p.openScopes.map((s) => {
    const b = p.myBid.get(s.id);
    const said = p.response.get(s.id);
    const recheck = p.toRecheck.some((r) => r.id === s.id);
    const status = recheck
      ? "Plans changed, check your price"
      : b
      ? BID_STATUS_LABEL[b.status] ?? b.status
      : s.status !== "bidding"
        ? "Closed"
        : said === "wont_bid"
          ? "You said not this time"
          : "Waiting for your price";
    const tone = recheck ? "open" : b?.status === "awarded" ? "signed" : !b && s.status === "bidding" && said !== "wont_bid" ? "open" : "draft";
    return { s, b, status, tone, recheck };
  });
  return (
    <>
      <h1>Bids</h1>
      <p className="muted" style={{ marginTop: 0 }}>Open a package to see the plans, answer the checklist and send your price. You can change your price until the work is awarded.</p>
      <PaperworkRule />
      {rows.length === 0 ? (
        <section className="card"><p className="muted" style={{ margin: 0 }}>Nothing to bid on right now. We&apos;ll email you when a new package comes in.</p></section>
      ) : (
        <ul className="item-cards">
          {rows.map(({ s, b, status, tone, recheck }) => (
            <li key={s.id} className="card">
              <div className="item-head">
                <div>
                  <Link href={`/sub/scopes/${s.id}`} className="item-title">{s.title}</Link>
                  <div className="small muted">{p.jobName.get(s.project_id)}</div>
                </div>
                <span className={`badge ${tone}`}>{status}</span>
              </div>
              <div className="item-facts small">
                {s.bid_due && <span>Bids due <strong>{date(s.bid_due)}</strong>{s.status === "bidding" ? ` (${whenText(s.bid_due, p.today)})` : ""}</span>}
                <span>Your price <strong>{b ? money(b.amount) : "not sent"}</strong></span>
              </div>
              <div>
                <Link className={`btn${recheck || (!b && s.status === "bidding") ? " primary" : ""}`} href={`/sub/scopes/${s.id}`}>
                  {recheck ? "See what changed" : s.status === "bidding" ? (b ? "See plans or change your bid" : "See plans and bid") : "See package"}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
