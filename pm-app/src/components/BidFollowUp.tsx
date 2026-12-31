// Staff side of a bid package: who's been asked and where each sub stands,
// the scope checklist, and the bids lined up item by item.
import { date, money } from "@/lib/format";
import { levelBids, type ChecklistAnswer, type ChecklistItem } from "@/lib/trades";
import { resendInvites, saveChecklist } from "@/app/(staff)/projects/bid-actions";

export type InviteRow = {
  sub_id: string;
  sent_at: string | null;
  viewed_at: string | null;
  response: "will_bid" | "wont_bid" | null;
  responded_at: string | null;
  response_note: string | null;
};

/** One plain status per invited sub, furthest step wins. */
export function inviteStatus(i: InviteRow, hasBid: boolean): { label: string; badge: string; when: string | null } {
  if (hasBid) return { label: "Bid in", badge: "signed", when: null };
  if (i.response === "wont_bid") return { label: "Not bidding", badge: "declined", when: i.responded_at };
  if (i.response === "will_bid") return { label: "Will bid", badge: "active", when: i.responded_at };
  if (i.viewed_at) return { label: "Opened", badge: "viewed", when: i.viewed_at };
  if (i.sent_at) return { label: "Sent, not opened", badge: "sent", when: i.sent_at };
  return { label: "Not sent yet", badge: "draft", when: null };
}

export function InviteTracker({
  projectId,
  scopeId,
  invites,
  bidSubIds,
  subs,
  emails,
  canResend,
}: {
  projectId: string;
  scopeId: string;
  invites: InviteRow[];
  bidSubIds: Set<string>;
  subs: Map<string, { name: string; email: string | null }>;
  /** Latest invite email per sub. */
  emails: Map<string, { at: string; status: string }>;
  canResend: boolean;
}) {
  if (!invites.length) return null;
  const rows = invites
    .map((i) => ({ ...i, s: inviteStatus(i, bidSubIds.has(i.sub_id)) }))
    .sort((a, b) => (subs.get(a.sub_id)?.name ?? "").localeCompare(subs.get(b.sub_id)?.name ?? ""));
  const waiting = rows.filter((r) => r.s.label !== "Bid in" && r.s.label !== "Not bidding");
  const count = (l: string) => rows.filter((r) => r.s.label === l).length;
  const hidden = (
    <>
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="id" value={scopeId} />
    </>
  );
  return (
    <section className="card">
      <div className="page-head" style={{ marginBottom: 6 }}>
        <div>
          <h2 style={{ margin: 0 }}>Who&apos;s bidding</h2>
          <div className="small muted">
            {rows.length} invited · {count("Bid in")} bid in · {count("Will bid")} will bid · {count("Not bidding")} not bidding · {count("Opened") + count("Sent, not opened")} no answer yet
          </div>
        </div>
        {canResend && waiting.length > 0 && (
          <form action={resendInvites}>
            {hidden}
            <button className="btn small">Remind the {waiting.length} who haven&apos;t bid</button>
          </form>
        )}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Sub</th><th>Where they are</th><th>Last email</th><th className="no-print"></th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const sub = subs.get(r.sub_id);
              const mail = emails.get(r.sub_id);
              return (
                <tr key={r.sub_id}>
                  <td>{sub?.name}{!sub?.email ? <div className="small muted">No email on file</div> : null}</td>
                  <td>
                    <span className={`badge ${r.s.badge}`}>{r.s.label}</span>
                    {r.s.when ? <span className="small muted"> {date(r.s.when)}</span> : null}
                    {r.response_note ? <div className="small muted">&ldquo;{r.response_note}&rdquo;</div> : null}
                  </td>
                  <td className="small">
                    {mail ? (
                      <>
                        {date(mail.at)}
                        {mail.status !== "sent" ? <span className="muted"> (not sent)</span> : null}
                      </>
                    ) : (
                      <span className="muted">None</span>
                    )}
                  </td>
                  <td className="no-print">
                    {canResend && r.s.label !== "Bid in" && sub?.email && (
                      <form action={resendInvites}>
                        {hidden}
                        <input type="hidden" name="sub_id" value={r.sub_id} />
                        <button className="btn small">Resend</button>
                      </form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>
        Subs who haven&apos;t bid get a reminder email 3 days and 1 day before bids are due, unless they said they&apos;re not bidding.
      </p>
    </section>
  );
}

export function ChecklistEditor({
  projectId,
  scopeId,
  items,
  hasBids,
  open,
}: {
  projectId: string;
  scopeId: string;
  items: ChecklistItem[];
  hasBids: boolean;
  open: boolean;
}) {
  const base = items.filter((i) => !i.is_alternate).map((i) => i.label).join("\n");
  const alts = items.filter((i) => i.is_alternate).map((i) => i.label).join("\n");
  return (
    <form action={saveChecklist} className="stack">
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="id" value={scopeId} />
      <p className="small muted" style={{ margin: 0 }}>
        Subs mark each item <strong>in my price</strong>, <strong>not included</strong>, or <strong>separate price</strong>. Then every bid covers
        the same scope and you see what&apos;s missing before you award. One item per line.
      </p>
      <div className="form-grid">
        <label className="wide">
          Checklist items
          <textarea name="items" defaultValue={base} style={{ minHeight: "8rem" }} disabled={!open} />
        </label>
        <label className="wide">
          Alternates (optional add-ons you want priced separately)
          <textarea name="alternates" defaultValue={alts} placeholder="e.g. Upgrade to 2x6 exterior walls" disabled={!open} />
        </label>
      </div>
      {hasBids && open && (
        <p className="small notice" style={{ margin: 0 }}>Subs already bid. Items you keep keep their answers; new items show as &ldquo;no answer&rdquo; until they update their bid.</p>
      )}
      {open && <div><button className="btn">Save checklist</button></div>}
    </form>
  );
}

export function BidLeveling({
  items,
  bids,
  answers,
  subName,
  old = new Set(),
}: {
  items: ChecklistItem[];
  /** Bids priced before the plans changed: shown, but never called low. */
  old?: Set<string>;
  bids: { id: string; sub_id: string; amount: number }[];
  answers: ChecklistAnswer[];
  subName: Map<string, string>;
}) {
  if (!items.length || !bids.length) return null;
  const level = levelBids(items, bids, answers);
  const lv = new Map(level.map((l) => [l.bidId, l]));
  const by = new Map(answers.map((a) => [`${a.bid_id}:${a.item_id}`, a]));
  const lowTotal = Math.min(...level.filter((l) => !old.has(l.bidId)).map((l) => l.total));
  const gaps = items.filter((i) => !i.is_alternate && bids.some((b) => by.get(`${b.id}:${i.id}`)?.answer === "out"));
  // Bids typed in from a phone call or email (or sent before the checklist changed) have blanks.
  const unanswered = bids.filter((b) => items.some((i) => !i.is_alternate && !by.get(`${b.id}:${i.id}`)));
  const cell = (bidId: string, itemId: string) => {
    const a = by.get(`${bidId}:${itemId}`);
    if (!a) return <span className="muted">No answer</span>;
    if (a.answer === "in") return <span style={{ color: "var(--good)", fontWeight: 700 }}>✓ In</span>;
    if (a.answer === "out") return <span style={{ color: "var(--bad)", fontWeight: 700 }}>✗ Not included</span>;
    return <strong>+{money(a.amount ?? 0)}</strong>;
  };
  const row = (i: ChecklistItem) => (
    <tr key={i.id} style={gaps.includes(i) ? { background: "color-mix(in srgb, var(--bad) 8%, transparent)" } : undefined}>
      <td>{i.label}</td>
      {bids.map((b) => (
        <td key={b.id} className="small">
          {cell(b.id, i.id)}
          {by.get(`${b.id}:${i.id}`)?.note ? <div className="muted">{by.get(`${b.id}:${i.id}`)?.note}</div> : null}
        </td>
      ))}
    </tr>
  );
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Bids side by side</h2>
      {gaps.length > 0 ? (
        <p className="notice small" style={{ marginTop: 0 }}>
          <strong>Scope gap:</strong> {gaps.map((g) => g.label).join(", ")} {gaps.length === 1 ? "is" : "are"} left out of at least one bid. Ask
          that sub to price it, or plan to buy it separately.
        </p>
      ) : unanswered.length === 0 ? (
        <p className="small muted" style={{ marginTop: 0 }}>Every bid covers every checklist item.</p>
      ) : null}
      {unanswered.length > 0 && (
        <p className="small muted" style={{ marginTop: 0 }}>
          Checklist items with no answer from {unanswered.map((b) => subName.get(b.sub_id) ?? "a sub").join(", ")} (typed-in bids
          and older bids have none). Check their PDF or ask them what&apos;s included before you award.
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              {bids.map((b) => <th key={b.id}>{subName.get(b.sub_id)}{old.has(b.id) && <div><span className="badge declined">Old plans</span></div>}</th>)}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Their price</strong></td>
              {bids.map((b) => <td key={b.id}>{money(b.amount)}</td>)}
            </tr>
            {items.filter((i) => !i.is_alternate).map(row)}
            <tr>
              <td><strong>With everything in</strong><div className="small muted">Their price plus items they priced separately</div></td>
              {bids.map((b) => {
                const l = lv.get(b.id)!;
                return (
                  <td key={b.id}>
                    <strong>{money(l.total)}</strong>
                    {l.total === lowTotal && !old.has(b.id) && bids.length > 1 ? <span className="badge signed" style={{ marginLeft: 6 }}>Low</span> : null}
                    {l.out.length ? <div className="small" style={{ color: "var(--bad)" }}>Still missing {l.out.length} item{l.out.length === 1 ? "" : "s"}</div> : null}
                    {l.unanswered.length ? <div className="small muted">{l.unanswered.length} not answered</div> : null}
                  </td>
                );
              })}
            </tr>
            {items.some((i) => i.is_alternate) && (
              <tr><td colSpan={bids.length + 1} className="small muted"><strong>Alternates</strong> (not in the totals above)</td></tr>
            )}
            {items.filter((i) => i.is_alternate).map(row)}
          </tbody>
        </table>
      </div>
    </section>
  );
}
