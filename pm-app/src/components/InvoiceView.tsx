import { date, money } from "@/lib/format";
import type { ClientInvoice, InvoiceLine, Payment } from "@/lib/invoices";

/** The invoice as the client sees it (also what prints). */
export function InvoiceView({
  invoice, lines, payments, company, project, clientName,
}: {
  invoice: ClientInvoice;
  lines: InvoiceLine[];
  payments: Payment[];
  company: { name: string; address?: string | null; phone?: string | null; email?: string | null; payment_instructions?: string | null } | null;
  project: { name: string; address?: string | null };
  clientName?: string | null;
}) {
  const total = lines.reduce((s, l) => s + Number(l.amount), 0);
  const paid = payments.reduce((s, p) => s + Number(p.amount), 0);
  return (
    <section className="card stack">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <strong>{company?.name}</strong>
          <div className="small muted">{[company?.address, company?.phone, company?.email].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="right">
          <h1 style={{ margin: 0 }}>Invoice #{invoice.number}</h1>
          <div className="small">Date {date(invoice.invoice_date)}{invoice.due_date ? ` · Due ${date(invoice.due_date)}` : ""}</div>
        </div>
      </div>
      <div className="small">
        {clientName ? <div><strong>Bill to:</strong> {clientName}</div> : null}
        <div><strong>Job:</strong> {project.name}{project.address ? `, ${project.address}` : ""}</div>
      </div>
      <table>
        <thead><tr><th>Description</th><th className="right">Amount</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}><td>{l.description}</td><td className="right">{money(l.amount)}</td></tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td className="right"><strong>Total</strong></td><td className="right"><strong>{money(total)}</strong></td></tr>
          {paid > 0 && <tr><td className="right">Paid</td><td className="right">{money(paid)}</td></tr>}
          {paid > 0 && <tr><td className="right"><strong>Balance due</strong></td><td className="right"><strong>{money(total - paid)}</strong></td></tr>}
        </tfoot>
      </table>
      {invoice.notes && <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{invoice.notes}</p>}
      {company?.payment_instructions && total - paid > 0 && (
        <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}><strong>How to pay:</strong> {company.payment_instructions}</p>
      )}
    </section>
  );
}
