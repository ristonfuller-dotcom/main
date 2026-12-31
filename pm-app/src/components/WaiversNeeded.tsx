import { date, money } from "@/lib/format";
import { waiversToSign, type SubInvoice } from "@/lib/subs";
import { createClient } from "@/lib/supabase/server";

/**
 * Sub portal: the lien waivers we still need. A conditional one for each
 * invoice, and an unconditional one for each payment made. The next payment
 * waits until they're in. The app fills each waiver in from the invoice; the
 * sub reads it and signs by typing their name. Uploading a waiver signed on
 * paper still works.
 */
export async function WaiversNeeded({
  invoices,
  back,
  action,
  signAction,
  titles,
}: {
  invoices: SubInvoice[];
  back: string;
  action: (fd: FormData) => Promise<void>;
  signAction: (fd: FormData) => Promise<void>;
  titles: Map<string, string>;
}) {
  const need = waiversToSign(invoices).map(({ i, kind }) => ({
    i,
    kind,
    why:
      kind === "unconditional"
        ? `Paid${i.paid_date ? ` ${date(i.paid_date)}` : ""}${i.paid_ref ? ` (${i.paid_ref})` : ""}. Sign the unconditional waiver for this payment.`
        : i.extra_denied_amount
          ? `The ${money(i.extra_denied_amount)} of extra work wasn't approved (${i.extra_denied_reason}), so this waiver is for the new amount. Sign it so the invoice can be paid.`
          : "Sign the conditional waiver for this invoice so it can be paid.",
  }));
  if (!need.length) return null;
  const supabase = await createClient();
  const texts = await Promise.all(
    need.map(async ({ i, kind }) => {
      const { data } = await supabase.rpc("lien_waiver_text", { p_invoice_id: i.id, p_kind: kind });
      return (data as string | null) ?? null;
    }),
  );
  return (
    <section className="card stack" id="waivers">
      <h2 style={{ margin: 0 }}>Lien waivers to sign ({need.length})</h2>
      <p className="small muted" style={{ margin: 0 }}>
        We filled these in from your invoice. Read it, then type your name to sign. Your next payment waits until they&apos;re signed.
      </p>
      {need.map(({ i, kind, why }, n) => {
        const body = texts[n];
        const [heading, ...paras] = (body ?? "").split("\n\n");
        return (
          <div key={`${i.id}-${kind}`} className="stack" style={{ borderTop: "1px solid var(--line, #ddd)", paddingTop: 8 }}>
            <div className="row" style={{ alignItems: "center" }}>
              <div style={{ flex: "1 1 260px" }}>
                <strong>{titles.get(i.subcontract_id) ?? "Invoice"} {i.invoice_no ? `#${i.invoice_no}` : ""}, {money(i.amount)}</strong>
                <div className="small muted">{why}</div>
              </div>
              <span className={`badge ${kind === "unconditional" ? "punch_list" : "sent"}`}>{kind === "unconditional" ? "Unconditional" : "Conditional"}</span>
            </div>
            {body && (
              <details className="waiver-open" open={n === 0}>
                <summary className="btn">Read and sign</summary>
                <div className="waiver-preview" style={{ background: "#fff", color: "#111", border: "1px solid #ccc", borderRadius: 6, padding: "0.75rem 1rem", maxHeight: "22rem", overflowY: "auto" }}>
                  <div style={{ fontWeight: 700, textAlign: "center", marginBottom: "0.5rem" }}>{heading}</div>
                  {paras.map((p, k) => (
                    <p key={k} className="small" style={{ whiteSpace: "pre-wrap", margin: "0 0 0.6rem" }}>{p}</p>
                  ))}
                </div>
                <form action={signAction} className="stack">
                  <input type="hidden" name="invoice_id" value={i.id} />
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="back" value={back} />
                  <label className="check">
                    <input type="checkbox" name="agree" required />{" "}
                    {kind === "unconditional"
                      ? "I read this waiver, we have been paid this amount, and I sign it for my company."
                      : "I read this waiver and sign it for my company."}
                  </label>
                  <div className="form-grid">
                    <label>Type your full name to sign<input name="signed_name" required autoComplete="name" /></label>
                    <label>Your title<input name="signed_title" placeholder="e.g. Owner" /></label>
                  </div>
                  <div><button className="btn primary">Sign waiver</button></div>
                </form>
              </details>
            )}
            <details>
              <summary className="small">Signed one on paper instead? Upload it</summary>
              <form action={action} className="row" style={{ alignItems: "center", marginTop: 6 }}>
                <input type="hidden" name="invoice_id" value={i.id} />
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="back" value={back} />
                <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" required aria-label="Signed waiver" />
                <button className="btn small">Send waiver</button>
              </form>
            </details>
          </div>
        );
      })}
    </section>
  );
}
