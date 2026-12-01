"use client";

import { useState } from "react";
import { ProposalView } from "@/components/ProposalView";
import { priceTotals } from "@/lib/estimate-math";
import { money } from "@/lib/format";
import type { ClientEstimate, CompanySettings } from "@/lib/types";
import { clientDecline, clientSign } from "../../actions";

export function SignPanel({ estimate, company }: { estimate: ClientEstimate; company: CompanySettings | null }) {
  const canSign = estimate.status === "sent" || estimate.status === "viewed";
  const [selected, setSelected] = useState(
    () => new Set(estimate.lines.filter((l) => l.is_optional && l.is_selected).map((l) => l.id)),
  );
  const options = estimate.lines.filter((l) => l.is_optional);
  const totals = priceTotals(
    estimate.lines.map((l) => ({ ...l, is_selected: l.is_optional ? selected.has(l.id) : true })),
    Number(estimate.project.tax_rate),
  );

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <>
      <ProposalView estimate={estimate} company={company} selectedOptional={canSign ? selected : undefined} />
      {canSign ? (
        <section className="card proposal no-print">
          <h2>Accept and sign</h2>
          <form action={clientSign} className="stack">
            <input type="hidden" name="id" value={estimate.id} />
            {options.length ? (
              <fieldset className="stack" style={{ border: "none", padding: 0, margin: 0 }}>
                <legend className="small muted" style={{ marginBottom: "0.4rem" }}>
                  Choose any options you want added
                </legend>
                {options.map((l) => (
                  <label key={l.id} className="check">
                    <input
                      type="checkbox"
                      name="opt"
                      value={l.id}
                      checked={selected.has(l.id)}
                      onChange={(e) => toggle(l.id, e.target.checked)}
                    />
                    {l.name} (+{money(l.price)})
                  </label>
                ))}
              </fieldset>
            ) : null}
            <p style={{ fontSize: "1.1rem" }}>
              Total: <strong>{money(totals.total)}</strong>
            </p>
            <label>
              Type your full name as your signature
              <input name="signer_name" required autoComplete="name" />
            </label>
            <label className="check">
              <input type="checkbox" name="agree" required /> I accept this proposal and its terms, and I agree that
              typing my name is my signature.
            </label>
            <div>
              <button className="btn primary">Sign</button>
            </div>
          </form>
          <details style={{ marginTop: "1rem" }}>
            <summary className="small">Decline this estimate</summary>
            <form action={clientDecline} className="row" style={{ marginTop: "0.5rem" }}>
              <input type="hidden" name="id" value={estimate.id} />
              <input name="reason" placeholder="Anything you'd like changed? (optional)" style={{ flex: 1 }} />
              <button className="btn danger">Decline</button>
            </form>
          </details>
        </section>
      ) : null}
    </>
  );
}
