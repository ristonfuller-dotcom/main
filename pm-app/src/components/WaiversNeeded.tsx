import { date, money } from "@/lib/format";
import type { SubInvoice } from "@/lib/subs";

/**
 * Sub portal: the lien waivers we still need. A conditional one for each
 * approved invoice, and an unconditional one for each payment made. The next
 * payment waits until they're in.
 */
export function WaiversNeeded({
  invoices,
  back,
  action,
  titles,
}: {
  invoices: SubInvoice[];
  back: string;
  action: (fd: FormData) => Promise<void>;
  titles: Map<string, string>;
}) {
  const need = invoices
    .filter((i) => !i.is_retainage_release)
    .map((i) =>
      i.status === "paid" && i.waiver_status !== "unconditional"
        ? { i, kind: "unconditional" as const, why: `Paid${i.paid_date ? ` ${date(i.paid_date)}` : ""}. Send an unconditional waiver for this payment.` }
        : (i.status === "approved" || i.status === "submitted") && (i.waiver_status ?? "none") === "none"
          ? { i, kind: "conditional" as const, why: "Send a conditional waiver for this invoice so it can be paid." }
          : null,
    )
    .filter((x): x is NonNullable<typeof x> => !!x);
  if (!need.length) return null;
  return (
    <section className="card stack" id="waivers">
      <h2 style={{ margin: 0 }}>Lien waivers we need ({need.length})</h2>
      <p className="small muted" style={{ margin: 0 }}>Your next payment waits until these are in. Upload a signed PDF or a clear photo.</p>
      {need.map(({ i, kind, why }) => (
        <form key={i.id} action={action} className="row" style={{ alignItems: "center", borderTop: "1px solid var(--line, #ddd)", paddingTop: 8 }}>
          <input type="hidden" name="invoice_id" value={i.id} />
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="back" value={back} />
          <div style={{ flex: "1 1 260px" }}>
            <strong>{titles.get(i.subcontract_id) ?? "Invoice"} {i.invoice_no ? `#${i.invoice_no}` : ""}, {money(i.amount)}</strong>
            <div className="small muted">{why}</div>
          </div>
          <span className={`badge ${kind === "unconditional" ? "punch_list" : "sent"}`}>{kind === "unconditional" ? "Unconditional" : "Conditional"}</span>
          <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" required aria-label="Signed waiver" />
          <button className="btn small primary">Send waiver</button>
        </form>
      ))}
    </section>
  );
}
