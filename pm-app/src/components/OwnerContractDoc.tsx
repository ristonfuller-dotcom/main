import { date, money } from "@/lib/format";
import { AMOUNT_LABEL, KIND_LABEL, type OwnerContract } from "@/lib/owner-portal";

type Party = { name: string | null; address?: string | null; phone?: string | null; email?: string | null } | null;

/** The owner contract as a printable page. Same for staff (preview) and the owner. */
export function OwnerContractDoc({
  c,
  company,
  owner,
  job,
}: {
  c: OwnerContract;
  company: Party;
  owner: Party;
  job: { name: string; address: string | null } | null;
}) {
  const companyName = company?.name && company.name !== "Your Company" ? company.name : "The Contractor";
  const block = (title: string, body: string | null) =>
    body?.trim() ? (
      <div>
        <h3 style={{ marginBottom: 4 }}>{title}</h3>
        <p style={{ whiteSpace: "pre-wrap", marginTop: 0 }}>{body}</p>
      </div>
    ) : null;
  return (
    <article className="card stack owner-contract-doc">
      <div className="small muted">Construction contract</div>
      <h2 style={{ margin: 0 }}>{job?.name ?? "Job"}</h2>
      {job?.address ? <div className="small muted">{job.address}</div> : null}
      <div className="grid-2">
        <div>
          <div className="small muted">Contractor</div>
          <strong>{companyName}</strong>
          {[company?.address, company?.phone, company?.email].filter(Boolean).map((x) => (
            <div key={x as string} className="small">{x}</div>
          ))}
        </div>
        <div>
          <div className="small muted">Owner</div>
          <strong>{owner?.name ?? "Owner"}</strong>
          {[owner?.address, owner?.phone, owner?.email].filter(Boolean).map((x) => (
            <div key={x as string} className="small">{x}</div>
          ))}
        </div>
      </div>
      <table>
        <tbody>
          <tr><td>Contract type</td><td className="right"><strong>{KIND_LABEL[c.kind]}</strong></td></tr>
          {c.amount > 0 ? <tr><td>{AMOUNT_LABEL[c.kind]}</td><td className="right"><strong>{money(c.amount)}</strong></td></tr> : null}
          {c.kind !== "fixed_price" && c.fee_percent != null ? <tr><td>Contractor&apos;s fee</td><td className="right">{Number(c.fee_percent)}% of the cost of the work</td></tr> : null}
          {c.start_date || c.finish_date ? <tr><td>Start and finish</td><td className="right">{date(c.start_date)} to {date(c.finish_date)}</td></tr> : null}
        </tbody>
      </table>
      {c.kind === "cost_plus" ? (
        <p className="small" style={{ margin: 0 }}>The Owner pays the actual cost of the work (subcontractors, materials, equipment, permits and site costs) plus the Contractor&apos;s fee. Any estimated total is a budget, not a fixed price.</p>
      ) : null}
      {c.kind === "gmp" ? (
        <p className="small" style={{ margin: 0 }}>The Owner pays the actual cost of the work plus the Contractor&apos;s fee, but never more than the guaranteed maximum price, as changed by signed change orders.</p>
      ) : null}
      {block("Payment terms", c.payment_terms)}
      {block("Scope of work", c.scope_of_work)}
      {block("Not included (exclusions)", c.exclusions)}
      {block("Special terms", c.special_terms)}
      {block("Terms and conditions", c.terms)}
      <div className="grid-2" style={{ marginTop: 8 }}>
        <div>
          <div className="small muted">For the Owner</div>
          {c.signed_at ? (
            <>
              <div className="signature">{c.signed_name}</div>
              <div className="small muted">
                Signed {date(c.signed_at)}
                {c.signed_how === "paper" ? " (on paper)" : " in the owner portal"}
              </div>
            </>
          ) : (
            <div className="small muted">Not signed yet</div>
          )}
        </div>
        <div>
          <div className="small muted">For {companyName}</div>
          {c.sent_at ? <div className="small">Offered {date(c.sent_at)}</div> : <div className="small muted">Draft, not sent</div>}
        </div>
      </div>
    </article>
  );
}
