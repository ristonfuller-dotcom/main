import Link from "next/link";
import { date, money } from "@/lib/format";
import type { ContractView } from "@/lib/contract";
import { markContractSigned } from "@/app/(staff)/subs/actions";

/** The subcontract itself, as both sides see it (and print it). */
export function ContractDoc({ c }: { c: ContractView }) {
  const included = c.checklist.filter((i) => !i.is_alternate && i.answer === "in");
  const notIn = c.checklist.filter((i) => !i.is_alternate && (i.answer === "out" || i.answer === "price"));
  const alts = c.checklist.filter((i) => i.is_alternate && i.answer === "price");
  const from = c.company?.name && c.company.name !== "Your Company" ? c.company.name : "The Contractor";
  return (
    <article className="card contract-doc stack">
      <div>
        <h2 style={{ margin: 0 }}>Subcontract agreement</h2>
        <div className="small muted">Made {date(c.created_at)}</div>
      </div>
      <div className="grid-2">
        <div>
          <div className="small muted">Contractor</div>
          <strong>{from}</strong>
          {c.company?.address ? <div className="small">{c.company.address}</div> : null}
          {c.company?.phone ? <div className="small">{c.company.phone}</div> : null}
        </div>
        <div>
          <div className="small muted">Subcontractor</div>
          <strong>{c.sub?.name}</strong>
          {c.sub?.contact_name ? <div className="small">{c.sub.contact_name}</div> : null}
          {c.sub?.phone || c.sub?.email ? <div className="small">{[c.sub?.phone, c.sub?.email].filter(Boolean).join(" · ")}</div> : null}
        </div>
      </div>
      <div className="grid-2">
        <div>
          <div className="small muted">Job</div>
          <strong>{c.job?.name}</strong>
          {c.job?.address ? <div className="small">{c.job.address}</div> : null}
        </div>
        <div>
          <div className="small muted">Work and price</div>
          <strong>{c.title}: {money(c.amount)}</strong>
        </div>
      </div>
      {(c.start_date || c.finish_date) && (
        <div className="grid-2">
          <div>
            <div className="small muted">Start</div>
            <strong>{c.start_date ? date(c.start_date) : "To be set"}</strong>
          </div>
          <div>
            <div className="small muted">Finish</div>
            <strong>{c.finish_date ? date(c.finish_date) : "To be set"}</strong>
          </div>
        </div>
      )}

      <section>
        <h3 style={{ marginBottom: 4 }}>Scope of work</h3>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{c.scope_of_work || c.scope?.description || "All work for this trade shown on the plans and specs."}</p>
        {c.bid?.notes ? <p className="small" style={{ whiteSpace: "pre-wrap" }}><strong>Subcontractor&apos;s notes:</strong> {c.bid.notes}</p> : null}
        {included.length > 0 && (
          <p className="small" style={{ marginBottom: 0 }}><strong>Included in the price:</strong> {included.map((i) => i.label).join("; ")}.</p>
        )}
        {(notIn.length > 0 || c.bid?.exclusions) && (
          <p className="small" style={{ marginBottom: 0 }}>
            <strong>Not included:</strong>{" "}
            {[...notIn.map((i) => (i.answer === "price" ? `${i.label} (offered separately at ${money(i.amount ?? 0)})` : i.label)), c.bid?.exclusions]
              .filter(Boolean)
              .join("; ")}
            .
          </p>
        )}
        {alts.length > 0 && (
          <p className="small" style={{ marginBottom: 0 }}>
            <strong>Alternates offered (not in this price; added only by change order):</strong>{" "}
            {alts.map((i) => `${i.label} ${money(i.amount ?? 0)}`).join("; ")}.
          </p>
        )}
      </section>

      {c.schedule.length > 0 && (
        <section>
          <h3 style={{ marginBottom: 4 }}>Your tasks on the job schedule</h3>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {c.schedule.map((t, n) => (
              <li key={n}>{t.name}: {t.start_date ? `${date(t.start_date)} to ${date(t.end_date)}` : "dates to be set"}</li>
            ))}
          </ul>
          <div className="small muted">Dates may move with the job. You&apos;ll see the current dates in your portal.</div>
        </section>
      )}

      {c.special_terms ? (
        <section>
          <h3 style={{ marginBottom: 4 }}>Special conditions for this job</h3>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{c.special_terms}</p>
        </section>
      ) : null}

      <section>
        <h3 style={{ marginBottom: 4 }}>Terms</h3>
        <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{c.terms || "Standard terms on file."}</p>
      </section>

      <section>
        <h3 style={{ marginBottom: 4 }}>Signature</h3>
        {c.signed_at ? (
          <p style={{ margin: 0 }}>
            Signed by <strong>{c.signed_name}</strong> on {date(c.signed_at)}
            {c.signed_how === "paper" ? " (on paper)" : " (in the portal)"}.
          </p>
        ) : !c.sign_required ? (
          <p className="small muted" style={{ margin: 0 }}>This contract was set up before signing in the app. No signature needed here.</p>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>Not signed yet.</p>
        )}
      </section>
    </article>
  );
}

/** Staff: is this contract signed? Mark one signed on paper, or open it to print. */
export function ContractStatus({
  contract,
  subName,
  projectId,
  back,
}: {
  contract: { id: string; title: string; amount: number; sign_required: boolean; signed_at: string | null; signed_name: string | null; signed_how: string | null; sent_at?: string | null };
  subName: string;
  projectId: string;
  back: string;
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
                <button className="btn small primary">Mark signed</button>
              </form>
            </details>
          )}
        </div>
      </div>
    </section>
  );
}
