import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { INV_BADGE, INV_STATUS_LABEL, loadInvoices } from "@/lib/invoices";
import { InvoiceView } from "@/components/InvoiceView";
import { PrintButton } from "@/components/PrintButton";
import {
  addChangeOrderLines, addInvoiceLine, deleteInvoice, deleteInvoiceLine, deletePayment, recordPayment, saveInvoiceHeader, setInvoiceStatus,
} from "../../../invoice-actions";

export const metadata = { title: "Client invoice" };

export default async function InvoicePage({ params, searchParams }: { params: Promise<{ id: string; invId: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id, invId } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const [{ data: project }, { data: company }, all] = await Promise.all([
    supabase.from("projects").select("id, name, address, client_id, contract_price, clients(name)").eq("id", id).maybeSingle(),
    supabase.from("company_settings").select("*").single(),
    loadInvoices(supabase, id),
  ]);
  const inv = all.invoices.find((i) => i.id === invId);
  if (!project || !inv) notFound();
  const lines = all.lines.filter((l) => l.invoice_id === invId);
  const payments = all.payments.filter((p) => p.invoice_id === invId);
  const { data: cos } = await supabase.from("change_orders").select("id, number, title, price_change").eq("project_id", id).eq("status", "approved").order("number");
  const unbilled = (cos ?? []).filter((c) => !all.billedCoIds.has(c.id as string) && Number(c.price_change) !== 0);
  const hidden = (<><input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={invId} /></>);
  const draft = inv.status === "draft";
  const clientName = (project.clients as unknown as { name: string } | null)?.name;

  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> /{" "}
        <Link href={`/projects/${id}/invoices`}>Client invoices</Link>
      </div>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <span className={`badge ${INV_BADGE[inv.status]}`}>{INV_STATUS_LABEL[inv.status]}</span>
        {inv.sent_at && <span className="small muted">Sent {date(inv.sent_at)}</span>}
        <span className="spacer" />
        <PrintButton />
      </div>
      {error && <p className="error no-print">{error}</p>}

      <InvoiceView invoice={inv} lines={lines} payments={payments} company={company} project={{ name: project.name as string, address: project.address as string | null }} clientName={clientName} />

      <div className="no-print">
        {draft && (
          <>
            {lines.length > 0 && (
              <section className="card">
                <h2 style={{ marginTop: 0 }}>Lines</h2>
                {lines.map((l) => (
                  <form key={l.id} action={deleteInvoiceLine} className="row small">
                    {hidden}<input type="hidden" name="line_id" value={l.id} />
                    <span style={{ flex: 1 }}>{l.description}</span><span>{money(l.amount)}</span>
                    <button className="btn small danger" aria-label="Remove line">✕</button>
                  </form>
                ))}
              </section>
            )}
            <div className="grid-2">
              {Number(project.contract_price) > 0 && (
                <form action={addInvoiceLine} className="card stack">
                  <h2 style={{ margin: 0 }}>Bill a % of the contract</h2>
                  {hidden}<input type="hidden" name="kind" value="percent" />
                  <div className="small muted">Contract {money(project.contract_price as number)} · already billed {money(all.billed)}</div>
                  <label>Percent<input name="percent" type="number" step="0.01" required placeholder="e.g. 25" /></label>
                  <label>Description (optional)<input name="description" placeholder="e.g. Framing complete" /></label>
                  <div><button className="btn">Add line</button></div>
                </form>
              )}
              <form action={addInvoiceLine} className="card stack">
                <h2 style={{ margin: 0 }}>Add a line</h2>
                {hidden}
                <label>Description<input name="description" required /></label>
                <label>Amount ($)<input name="amount" type="number" step="0.01" required /></label>
                <div><button className="btn">Add line</button></div>
              </form>
              {unbilled.length > 0 && (
                <form action={addChangeOrderLines} className="card stack">
                  <h2 style={{ margin: 0 }}>Approved change orders not billed yet</h2>
                  {hidden}
                  {unbilled.map((c) => (
                    <label key={c.id as string} className="row small" style={{ flexDirection: "row", fontWeight: 400 }}>
                      <input type="checkbox" name="co_ids" value={c.id as string} defaultChecked /> #{c.number as number} {c.title as string} · {money(c.price_change as number)}
                    </label>
                  ))}
                  <div><button className="btn">Add to invoice</button></div>
                </form>
              )}
            </div>
            <form action={saveInvoiceHeader} className="card stack">
              {hidden}
              <div className="form-grid">
                <label>Invoice date<input name="invoice_date" type="date" defaultValue={inv.invoice_date} /></label>
                <label>Due date<input name="due_date" type="date" defaultValue={inv.due_date ?? ""} /></label>
                <label className="wide">Note on the invoice<textarea name="notes" defaultValue={inv.notes ?? ""} /></label>
              </div>
              <div><button className="btn">Save</button></div>
            </form>
          </>
        )}

        <div className="row" style={{ marginBottom: "1rem" }}>
          {draft && lines.length > 0 && (
            <form action={setInvoiceStatus}>{hidden}<input type="hidden" name="to" value="sent" />
              <button className="btn primary">{project.client_id ? "Send to client portal" : "Mark sent"}</button>
            </form>
          )}
          {inv.status === "sent" && payments.length === 0 && (
            <form action={setInvoiceStatus}>{hidden}<input type="hidden" name="to" value="draft" /><button className="btn">Back to draft</button></form>
          )}
          {(inv.status === "sent" || inv.status === "draft") && payments.length === 0 && (
            <form action={setInvoiceStatus}>{hidden}<input type="hidden" name="to" value="void" /><button className="btn danger">Void</button></form>
          )}
          {draft && <form action={deleteInvoice}>{hidden}<button className="btn danger">Delete draft</button></form>}
        </div>

        {(inv.status === "sent" || inv.status === "paid") && (
          <section className="card stack">
            <h2 style={{ margin: 0 }}>Payments</h2>
            {payments.map((p) => (
              <form key={p.id} action={deletePayment} className="row small">
                {hidden}<input type="hidden" name="payment_id" value={p.id} />
                <span>{date(p.paid_date)}</span><span>{money(p.amount)}</span><span className="muted">{[p.method, p.reference].filter(Boolean).join(" · ")}</span>
                <button className="btn small danger" aria-label="Remove payment">✕</button>
              </form>
            ))}
            {inv.balance > 0 && (
              <form action={recordPayment} className="row">
                {hidden}
                <input name="amount" type="number" step="0.01" defaultValue={inv.balance} aria-label="Amount received" style={{ width: 130 }} />
                <input name="paid_date" type="date" aria-label="Date received" />
                <input name="method" placeholder="Check, ACH…" style={{ width: 110 }} />
                <input name="reference" placeholder="Check #" style={{ width: 100 }} />
                <button className="btn primary">Record payment</button>
              </form>
            )}
          </section>
        )}
      </div>
    </>
  );
}
