import Link from "next/link";
import { date, money } from "@/lib/format";
import { bidLists, companyName, type ContractView } from "@/lib/contract";
import { addContractScan, markContractSigned } from "@/app/(staff)/subs/actions";
import { SignatureLines } from "./SignatureLines";

/** The subcontract itself, as both sides see it (and print it). */
export function ContractDoc({ c }: { c: ContractView }) {
  const d = c.doc;
  const { included, notIncluded, alternates } = bidLists(d, money);
  const from = companyName(d.company);
  const reg = (no: string | null | undefined) => (no ? <div className="small">Alaska contractor registration {no}</div> : null);
  return (
    <article className="card contract-doc stack">
      <div>
        <h2 style={{ margin: 0 }}>Subcontract agreement</h2>
        <div className="small muted">Made {date(d.created_at)}</div>
      </div>
      <div className="grid-2">
        <div>
          <div className="small muted">Contractor</div>
          <strong>{from}</strong>
          {[d.company?.address, d.company?.phone, d.company?.email].filter(Boolean).map((x) => <div key={x} className="small">{x}</div>)}
          {reg(d.company?.license_no)}
        </div>
        <div>
          <div className="small muted">Subcontractor</div>
          <strong>{d.sub?.name}</strong>
          {[d.sub?.contact_name, d.sub?.address].filter(Boolean).map((x) => <div key={x} className="small">{x}</div>)}
          {d.sub?.phone || d.sub?.email ? <div className="small">{[d.sub?.phone, d.sub?.email].filter(Boolean).join(" · ")}</div> : null}
          {reg(d.sub?.license_no)}
        </div>
      </div>
      <div className="grid-2">
        <div>
          <div className="small muted">Job</div>
          <strong>{d.job?.name}</strong>
          {d.job?.address ? <div className="small">{d.job.address}</div> : null}
          {d.job?.legal_description ? <div className="small">Legal description: {d.job.legal_description}</div> : null}
          {d.job?.property_owner ? <div className="small">Property owner: {d.job.property_owner}</div> : null}
        </div>
        <div>
          <div className="small muted">Work and price</div>
          <strong>{d.title}: {money(d.amount)}</strong>
          {Number(d.changes) !== 0 ? <div className="small">Change orders already approved: {money(d.changes)}. Total {money(Number(d.amount) + Number(d.changes))}.</div> : null}
          <div className="small">Retainage: {Number(d.retainage_pct) > 0 ? `${Number(d.retainage_pct)}% of each payment` : "none"}</div>
        </div>
      </div>
      {(d.start_date || d.finish_date) && (
        <div className="grid-2">
          <div>
            <div className="small muted">Start</div>
            <strong>{d.start_date ? date(d.start_date) : "To be set"}</strong>
          </div>
          <div>
            <div className="small muted">Finish</div>
            <strong>{d.finish_date ? date(d.finish_date) : "To be set"}</strong>
          </div>
        </div>
      )}

      <section>
        <h3 style={{ marginBottom: 4 }}>Scope of work</h3>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{d.scope_of_work || d.scope?.description || "All work for this trade shown on the plans and specs."}</p>
        {d.bid?.notes ? <p className="small" style={{ whiteSpace: "pre-wrap" }}><strong>Subcontractor&apos;s notes:</strong> {d.bid.notes}</p> : null}
        {included.length > 0 && (
          <p className="small" style={{ marginBottom: 0 }}><strong>Included in the price:</strong> {included.join("; ")}.</p>
        )}
        {notIncluded.length > 0 && (
          <p className="small" style={{ marginBottom: 0 }}><strong>Not included:</strong> {notIncluded.join("; ")}.</p>
        )}
        {alternates.length > 0 && (
          <p className="small" style={{ marginBottom: 0 }}>
            <strong>Alternates offered (not in this price; added only by change order):</strong> {alternates.join("; ")}.
          </p>
        )}
      </section>

      {d.plans.length > 0 && (
        <section>
          <h3 style={{ marginBottom: 4 }}>Plans and specs</h3>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {d.plans.map((x, n) => <li key={n}>{x.name}, added {date(x.added)}</li>)}
          </ul>
        </section>
      )}

      {d.schedule.length > 0 && (
        <section>
          <h3 style={{ marginBottom: 4 }}>Your tasks on the job schedule</h3>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {d.schedule.map((t, n) => (
              <li key={n}>{t.name}: {t.start_date ? `${date(t.start_date)} to ${date(t.end_date)}` : "dates to be set"}</li>
            ))}
          </ul>
          <div className="small muted">Dates may move with the job. You&apos;ll see the current dates in your portal.</div>
        </section>
      )}

      {d.special_terms ? (
        <section>
          <h3 style={{ marginBottom: 4 }}>Special conditions for this job</h3>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{d.special_terms}</p>
        </section>
      ) : null}

      <section>
        <h3 style={{ marginBottom: 4 }}>Terms</h3>
        <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{d.terms || "Standard terms on file."}</p>
      </section>

      <SignatureLines s={c} us={from} them={d.sub?.name ?? "the Subcontractor"} savedLater={d.saved_later} needed={c.sign_required} />
    </article>
  );
}

/** Staff: is this contract signed? Mark one signed on paper, or open it to print. */
export function ContractStatus({
  contract,
  subName,
  projectId,
  back,
  scans,
}: {
  contract: { id: string; title: string; amount: number; sign_required: boolean; signed_at: string | null; signed_name: string | null; signed_how: string | null; sent_at?: string | null };
  subName: string;
  projectId: string;
  back: string;
  /** Scans of a contract signed on paper. Leave out where they aren't loaded. */
  scans?: { id: string; file_name: string }[];
}) {
  const draft = contract.sent_at === null && !contract.signed_at;
  const waiting = !draft && contract.sign_required && !contract.signed_at;
  return (
    <section className={waiting ? "notice" : "card"} style={{ marginBottom: "1rem" }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <strong>Contract: {subName}, {money(contract.amount)}</strong>{" "}
          {draft ? (
            <span className="badge punch_list">Draft, not sent</span>
          ) : contract.signed_at ? (
            <span className="badge signed">Signed {date(contract.signed_at)}</span>
          ) : waiting ? (
            <span className="badge punch_list">Waiting for their signature</span>
          ) : (
            <span className="badge done">No signature needed</span>
          )}
          {draft && <div className="small">Fill in the scope and dates, then send it. The sub can&apos;t see it until you do.</div>}
          {waiting && <div className="small">They sign it in their portal. Their invoices can&apos;t be sent or paid until they do.</div>}
        </div>
        <div className="row">
          <Link className={`btn small${draft ? " primary" : ""}`} href={`/projects/${projectId}/contracts/${contract.id}`}>{draft ? "Fill in and send" : "Open contract"}</Link>
          {waiting && (
            <details>
              <summary className="btn small">Signed on paper</summary>
              <form action={markContractSigned} className="row" style={{ marginTop: 4 }}>
                <input type="hidden" name="contract_id" value={contract.id} />
                <input type="hidden" name="back" value={back} />
                <input name="signed_name" placeholder="Name of who signed" aria-label="Name of who signed" required />
                <input name="signed_title" placeholder="Their title" aria-label="Their title" style={{ width: 120 }} />
                <label className="small">Scan or photo<input type="file" name="scan" accept="application/pdf,image/jpeg,image/png" /></label>
                <button className="btn small primary">Mark signed</button>
              </form>
            </details>
          )}
        </div>
      </div>
      {scans && contract.signed_how === "paper" && (
        <div className="small" style={{ marginTop: 6 }}>
          {scans.map((x) => <a key={x.id} href={`/files/${x.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 {x.file_name}</a>)}
          {!scans.length && <strong>No scan of the paper contract yet. Add it so the signed copy can&apos;t get lost.</strong>}
          <form action={addContractScan} className="row" style={{ marginTop: 4 }}>
            <input type="hidden" name="contract_id" value={contract.id} />
            <input type="hidden" name="back" value={back} />
            <input type="file" name="scan" aria-label="Scan or photo of the signed contract" accept="application/pdf,image/jpeg,image/png" required />
            <button className="btn small">{scans.length ? "Add another" : "Add the scan"}</button>
          </form>
        </div>
      )}
    </section>
  );
}
