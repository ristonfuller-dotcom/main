// Plan and scope changes on packages out for bids: the "bidders don't know yet"
// bar, the list of what changed, and who has opened each notice.
import Link from "next/link";
import { date } from "@/lib/format";
import type { BidChange, ChangeItem } from "@/lib/bid-changes";
import type { PendingChange } from "@/lib/bid-changes-load";

export function ChangeList({ items }: { items: ChangeItem[] }) {
  return (
    <ul style={{ margin: "0.25rem 0", paddingLeft: "1.25rem" }}>
      {items.map((i, n) => (
        <li key={n} style={{ overflowWrap: "anywhere" }}>
          {i.text}
          {i.doc_id && <> <a className="small" href={`/files/${i.doc_id}`} target="_blank" rel="noopener noreferrer">Open</a></>}
        </li>
      ))}
    </ul>
  );
}

/** Shown on Bids and on a package until the bidders are told (or it's skipped). */
export function UntoldBar({ projectId, pending, scopeId }: { projectId: string; pending: PendingChange[]; scopeId?: string }) {
  const mine = scopeId ? pending.filter((p) => p.scopeId === scopeId) : pending;
  if (!mine.length) return null;
  const n = new Set(mine.flatMap((p) => p.bidders.map((b) => b.id))).size;
  return (
    <section className="notice row" style={{ justifyContent: "space-between", marginBottom: "1rem" }}>
      <div style={{ flex: "1 1 280px", minWidth: 0 }}>
        <strong>{n === 1 ? "The bidder hasn't" : `The ${n} bidders haven't`} been told about your changes.</strong>
        {scopeId ? <ChangeList items={mine[0].items} /> : <div className="small">Changed: {mine.map((p) => p.title).join(", ")}</div>}
      </div>
      <Link className="btn primary" href={`/projects/${projectId}/scopes/changes${scopeId ? `?pick=${scopeId}` : ""}`}>Tell the bidders</Link>
    </section>
  );
}

export type Receipt = { change_id: string; sub_id: string; seen_at: string | null };

/** Every notice sent on a package, newest first, with who has opened it. */
export function ChangesSent({ changes, receipts, subName }: { changes: BidChange[]; receipts: Receipt[]; subName: Map<string, string> }) {
  if (!changes.length) return null;
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Changes sent to bidders</h2>
      {changes.map((c, n) => {
        const got = receipts.filter((r) => r.change_id === c.id).sort((a, b) => (subName.get(a.sub_id) ?? "").localeCompare(subName.get(b.sub_id) ?? ""));
        const seen = got.filter((r) => r.seen_at);
        return (
          <details key={c.id} open={n === 0} style={{ marginBottom: "0.5rem" }}>
            <summary><strong>{date(c.sent_at)}</strong> · opened by {seen.length} of {got.length}</summary>
            <ChangeList items={c.items} />
            {c.note && <p style={{ margin: "0.25rem 0", whiteSpace: "pre-wrap" }}>&ldquo;{c.note}&rdquo;</p>}
            <ul className="doc-list" style={{ marginTop: "0.5rem" }}>
              {got.map((r) => (
                <li key={r.sub_id}>
                  <span className={`badge ${r.seen_at ? "signed" : "open"}`}>{r.seen_at ? "Opened" : "Not opened yet"}</span>
                  <span>{subName.get(r.sub_id)}</span>
                  {r.seen_at && <span className="small muted">{date(r.seen_at)}</span>}
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </section>
  );
}
