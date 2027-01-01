import { date, money } from "@/lib/format";
import { companyName as nameOf } from "@/lib/contract";
import { AMOUNT_LABEL, KIND_LABEL } from "@/lib/owner-portal";
import type { OwnerContractView } from "@/lib/owner-contract";
import { COST_PLUS_NOTE, GMP_NOTE } from "@/lib/contract-pdf";
import { SignatureLines } from "./SignatureLines";

/** The owner contract as a printable page. Same for staff (preview) and the owner. */
export function OwnerContractDoc({ view }: { view: OwnerContractView }) {
  const c = view.doc;
  const { company, owner, job } = c;
  const companyName = nameOf(company);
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
      {job?.legal_description ? <div className="small muted">Legal description: {job.legal_description}</div> : null}
      <div className="grid-2">
        <div>
          <div className="small muted">Contractor</div>
          <strong>{companyName}</strong>
          {[company?.address, company?.phone, company?.email].filter(Boolean).map((x) => (
            <div key={x as string} className="small">{x}</div>
          ))}
          {company?.license_no ? <div className="small">Alaska contractor registration {company.license_no}</div> : null}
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
        <p className="small" style={{ margin: 0 }}>{COST_PLUS_NOTE}</p>
      ) : null}
      {c.kind === "gmp" ? (
        <p className="small" style={{ margin: 0 }}>{GMP_NOTE}</p>
      ) : null}
      {block("Payment terms", c.payment_terms)}
      {block("Scope of work", c.scope_of_work)}
      {block("Not included (exclusions)", c.exclusions)}
      {c.allowances.length ? (
        <div>
          <h3 style={{ marginBottom: 4 }}>Allowances (included in the price)</h3>
          <table>
            <tbody>
              {c.allowances.map((a, n) => <tr key={n}><td>{a.item}</td><td className="right">{money(a.amount)}</td></tr>)}
            </tbody>
          </table>
        </div>
      ) : null}
      {block("Plans and files", c.plans.map((x) => `${x.name}, added ${date(x.added)}`).join("\n"))}
      {block("Special terms", c.special_terms)}
      {block("Terms and conditions", c.terms)}
      <SignatureLines s={view} us={companyName} them={owner?.name ?? "the Owner"} savedLater={c.saved_later} />
    </article>
  );
}
