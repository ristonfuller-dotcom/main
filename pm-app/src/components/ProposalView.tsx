import { priceTotals } from "@/lib/estimate-math";
import { date, money } from "@/lib/format";
import type { ClientEstimate, CompanySettings } from "@/lib/types";

/** The client-facing proposal: prices only. Used in the portal and the staff preview. */
export function ProposalView({
  estimate,
  company,
  selectedOptional,
}: {
  estimate: ClientEstimate;
  company: CompanySettings | null;
  /** Optional line ids the client has ticked; defaults to what is saved. */
  selectedOptional?: Set<string>;
}) {
  const lines = estimate.lines.map((l) => ({
    ...l,
    is_selected: l.is_optional ? (selectedOptional ? selectedOptional.has(l.id) : l.is_selected) : true,
  }));
  const included = lines.filter((l) => !l.is_optional);
  const options = lines.filter((l) => l.is_optional);
  const totals = priceTotals(lines, Number(estimate.project.tax_rate));
  const taxPct = Number((Number(estimate.project.tax_rate) * 100).toFixed(3));

  const groups: { name: string; lines: typeof included }[] = [];
  for (const l of included) {
    const name = l.group_name ?? "";
    const last = groups[groups.length - 1];
    if (last && last.name === name) last.lines.push(l);
    else groups.push({ name, lines: [l] });
  }

  return (
    <article className="proposal card">
      <header className="prop-head">
        <div>
          <div className="company">{company?.name ?? "Proposal"}</div>
          <div className="small muted">
            {[company?.address, company?.phone, company?.email].filter(Boolean).join(" · ")}
            {company?.license_no ? <div>License {company.license_no}</div> : null}
          </div>
        </div>
        <div className="right">
          <div style={{ fontWeight: 700 }}>{estimate.title}</div>
          <div className="small muted">
            Version {estimate.version}
            {estimate.sent_at ? ` · ${date(estimate.sent_at)}` : ""}
          </div>
        </div>
      </header>

      <div className="grid-2" style={{ marginBottom: "1rem" }}>
        <div>
          <div className="small muted">Prepared for</div>
          <div>{estimate.client?.name ?? "—"}</div>
        </div>
        <div>
          <div className="small muted">Project</div>
          <div>{estimate.project.name}</div>
          {estimate.project.address ? <div className="small">{estimate.project.address}</div> : null}
        </div>
      </div>

      {estimate.scope ? (
        <section style={{ marginBottom: "1rem" }}>
          <h3>Scope of work</h3>
          <p className="scope">{estimate.scope}</p>
        </section>
      ) : null}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Qty</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g, gi) => [
              g.name ? (
                <tr key={`g${gi}`} className="group-row">
                  <td colSpan={3}>{g.name}</td>
                </tr>
              ) : null,
              ...g.lines.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.name}
                    {l.is_allowance ? <span className="badge" style={{ marginLeft: 6 }}>Allowance</span> : null}
                    {l.description ? <div className="small muted">{l.description}</div> : null}
                  </td>
                  <td className="num">
                    {Number(l.quantity)} {l.unit}
                  </td>
                  <td className="num">{money(l.price)}</td>
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>

      {options.length ? (
        <section style={{ marginTop: "1rem" }}>
          <h3>Options you can add</h3>
          <table>
            <tbody>
              {options.map((l) => (
                <tr key={l.id} className={l.is_selected ? "" : "dim"}>
                  <td>
                    {l.is_selected ? "✓ " : ""}
                    {l.name}
                    {l.description ? <div className="small muted">{l.description}</div> : null}
                  </td>
                  <td className="num">
                    {Number(l.quantity)} {l.unit}
                  </td>
                  <td className="num">{money(l.price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <table className="totals" style={{ maxWidth: 320, marginTop: "1rem" }}>
        <tbody>
          <tr>
            <td>Subtotal</td>
            <td className="num">{money(totals.subtotal)}</td>
          </tr>
          {totals.tax ? (
            <tr>
              <td>Sales tax ({taxPct}%)</td>
              <td className="num">{money(totals.tax)}</td>
            </tr>
          ) : null}
          <tr className="grand">
            <td>Total</td>
            <td className="num">{money(totals.total)}</td>
          </tr>
        </tbody>
      </table>

      {lines.some((l) => l.is_allowance) ? (
        <p className="small muted">
          Allowance items are budget amounts for choices you make later. If your choice costs more or less, the
          difference is handled by a change order.
        </p>
      ) : null}

      {estimate.terms ? (
        <section style={{ marginTop: "1rem" }}>
          <h3>Terms</h3>
          <p className="scope small">{estimate.terms}</p>
        </section>
      ) : null}

      {estimate.signature ? (
        <section className="sig-box" style={{ marginTop: "1rem" }}>
          <div className="small muted">Accepted and signed{estimate.signature.signed_in_person ? " in person" : " electronically"}</div>
          <div className="signature-script">{estimate.signature.signer_name}</div>
          <div className="small">
            {date(estimate.signature.signed_at)} · {money(estimate.signature.total)}
          </div>
        </section>
      ) : null}
    </article>
  );
}
