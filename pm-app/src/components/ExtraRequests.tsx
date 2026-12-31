import { date, money } from "@/lib/format";
import type { ExtraRequest } from "@/lib/subs";
import { answerExtra } from "@/app/(staff)/subs/actions";
import { askExtra, withdrawExtra } from "@/app/sub/actions";

export type ExtraFile = { id: string; file_name: string; extra_request_id: string };

const Files = ({ files, id }: { files: ExtraFile[]; id: string }) =>
  files.filter((f) => f.extra_request_id === id).map((f) => (
    <a key={f.id} className="small" href={`/files/${f.id}`} target="_blank" rel="noopener noreferrer">📄 {f.file_name}</a>
  ));

const LABEL = { open: "Waiting for an answer", approved: "Approved", denied: "Not approved", withdrawn: "Taken back" } as const;
const BADGE = { open: "sent", approved: "signed", denied: "declined", withdrawn: "draft" } as const;

/** Sub portal: ask for a change order before billing it, and see the answers. */
export function AskExtra({ contracts, requests, files, back }: { contracts: { id: string; label: string }[]; requests: ExtraRequest[]; files: ExtraFile[]; back: string }) {
  if (!contracts.length && !requests.length) return null;
  const label = new Map(contracts.map((c) => [c.id, c.label]));
  return (
    <section className="card stack" id="extra">
      <h2 style={{ margin: 0 }}>Extra work</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Ask before you start. Once it&apos;s approved, it&apos;s added to your contract and you bill it like normal. Already did it? Put it on your invoice; it&apos;s paid if it&apos;s approved.
      </p>
      {requests.length > 0 && (
        <ul className="plain-list">
          {requests.map((r) => (
            <li key={r.id}>
              <div>
                <strong>{money(r.amount)}</strong> {r.reason}
                <div className="small muted">
                  {contracts.length > 1 && label.get(r.subcontract_id) ? `${label.get(r.subcontract_id)} · ` : ""}Asked {date(r.created_at)}
                  {r.status === "denied" && r.answer_note ? ` · Reason: ${r.answer_note}` : ""}
                </div>
                <Files files={files} id={r.id} />
              </div>
              <div className="row" style={{ alignItems: "center" }}>
                <span className={`badge ${BADGE[r.status]}`}>{LABEL[r.status]}</span>
                {r.status === "open" && (
                  <form action={withdrawExtra}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="back" value={back} />
                    <button className="btn small">Take it back</button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {contracts.length > 0 && (
        <details>
          <summary className="btn">Ask for a change order</summary>
          <form action={askExtra} className="stack" style={{ marginTop: "0.75rem" }}>
            <input type="hidden" name="back" value={back} />
            <div className="form-grid">
              {contracts.length === 1 ? (
                <input type="hidden" name="subcontract_id" value={contracts[0].id} />
              ) : (
                <label className="wide">
                  Job and contract
                  <select name="subcontract_id" required defaultValue="">
                    <option value="" disabled>Pick one…</option>
                    {contracts.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
              )}
              <label>Price for the extra<input name="ask_amount" inputMode="decimal" required placeholder="$" autoComplete="off" /></label>
              <label className="wide">What is it<input name="ask_reason" required maxLength={300} placeholder="e.g. Add a second hose bib at the garage" /></label>
              <label className="wide">Photo or PDF (optional)<input name="ask_file" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
            </div>
            <div><button className="btn primary">Send request</button></div>
          </form>
        </details>
      )}
    </section>
  );
}

/** Bills: subs asking for a yes before they do or bill extra work. */
export function ExtraToAnswer({ requests, files, back, who }: { requests: ExtraRequest[]; files: ExtraFile[]; back: string; who: (r: ExtraRequest) => { sub: string; work: string; contract: number; note?: string } }) {
  if (!requests.length) return null;
  return (
    <section className="card stack" id="extra">
      <h3 style={{ margin: 0 }}>Subs asking for extra work ({requests.length})</h3>
      <ul className="plain-list">
        {requests.map((r) => {
          const w = who(r);
          return (
            <li key={r.id}>
              <div>
                <strong>{w.sub}</strong> asks for <strong>{money(r.amount)}</strong>: {r.reason}
                <div className="small muted">{w.work} · asked {date(r.created_at)} · contract would go from {money(w.contract)} to {money(w.contract + Number(r.amount))}</div>
                {w.note ? <div className="small"><strong>{w.note}</strong></div> : null}
                <Files files={files} id={r.id} />
              </div>
              <div className="row" style={{ alignItems: "center" }}>
                <form action={answerExtra}>
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="back" value={back} />
                  <input type="hidden" name="answer" value="yes" />
                  <button className="btn small primary">Approve</button>
                </form>
                <details>
                  <summary className="small">Deny</summary>
                  <form action={answerExtra} className="row" style={{ marginTop: 4 }}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="back" value={back} />
                    <input name="note" required placeholder="Reason the sub will see" aria-label="Reason for denying" style={{ width: 160 }} />
                    <input type="hidden" name="answer" value="no" />
                    <button className="btn small danger">Deny</button>
                  </form>
                </details>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
