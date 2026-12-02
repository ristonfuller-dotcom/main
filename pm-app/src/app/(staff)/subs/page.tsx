import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { money } from "@/lib/format";
import { ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { SubInvoiceTable } from "@/components/SubInvoiceTable";
import { enterInvoice, saveSub } from "./actions";
import { docsForInvoices } from "@/lib/files";
import { getProfile } from "@/lib/auth";
import { gatherBills } from "@/lib/qbo-sync";
import { markExportedAsSent, sendToQuickBooks } from "../settings/qbo-actions";

export const metadata = { title: "Subs" };

type Sub = { id: string; name: string; trade: string | null; contact_name: string | null; email: string | null; phone: string | null };

export default async function SubsPage({ searchParams }: { searchParams: Promise<{ error?: string; approved?: string; qbo_sent?: string; qbo_error?: string; qbo_marked?: string }> }) {
  const { error, approved, qbo_sent, qbo_error, qbo_marked } = await searchParams;
  const supabase = await createClient();
  const me = await getProfile();
  const isOwner = me?.role === "owner";
  const [toQbo, { data: qboStatus }] = await Promise.all([gatherBills(supabase, true), supabase.rpc("qbo_status")]);
  const qboConnected = !!(qboStatus as { connected?: boolean } | null)?.connected;
  const sentCounts = qbo_sent?.split(",");
  const [{ data: subs }, { data: contracts }, { data: invoices }, { data: projects }, { data: logins }] = await Promise.all([
    supabase.from("subs").select("id, name, trade, contact_name, email, phone").order("name"),
    supabase.from("subcontracts").select("id, sub_id, project_id, title, amount"),
    supabase.from("sub_invoices").select("*").order("invoice_date", { ascending: false }),
    supabase.from("projects").select("id, name"),
    supabase.from("profiles").select("sub_id").eq("role", "sub"),
  ]);
  const list = (subs ?? []) as Sub[];
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const subName = new Map(list.map((s) => [s.id, s.name]));
  const jobName = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const contractTitle = new Map(cs.map((c) => [c.id, c.title]));
  const loggedIn = new Set((logins ?? []).map((l) => l.sub_id as string));
  const waiting = inv
    .filter((i) => i.status === "submitted" || i.status === "approved")
    .map((i) => ({ ...i, subName: subName.get(i.sub_id), jobName: jobName.get(i.project_id), contractTitle: contractTitle.get(i.subcontract_id) }))
    .sort((a, b) => (a.status === b.status ? a.invoice_date.localeCompare(b.invoice_date) : a.status === "submitted" ? -1 : 1));
  const docs = await docsForInvoices(supabase, waiting.map((i) => i.id));
  const billable = cs.filter((c) => ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining > 0);

  return (
    <>
      <div className="page-head">
        <h1>Subs</h1>
        <Link className="btn" href="/subs/paperwork">Paperwork report</Link>
      </div>
      {error && <p className="error">{error}</p>}
      {approved && <p className="success">Approved {approved} invoice{approved === "1" ? "" : "s"}. They are now in each job&apos;s costs and ready for QuickBooks.</p>}
      {sentCounts && <p className="success">Sent {sentCounts[0]} bill(s) to QuickBooks.{sentCounts[2] && sentCounts[2] !== "0" ? ` ${sentCounts[2]} paid in QuickBooks, now marked paid here.` : ""}</p>}
      {qbo_marked && <p className="success">Marked {qbo_marked} item(s) as entered in QuickBooks.</p>}
      {qbo_error && <p className="error">{qbo_error}</p>}

      {isOwner && (toQbo.length > 0 || qboConnected) && (
        <section className="card stack">
          <h2 style={{ margin: 0 }}>Send to QuickBooks</h2>
          <p className="small" style={{ margin: 0 }}>
            <strong>{toQbo.length}</strong> approved invoice{toQbo.length === 1 ? "" : "s"} ({money(toQbo.reduce((t, b) => t + b.amount, 0))}) waiting to go to QuickBooks as bills, each tagged to its job.
            Pay them in QuickBooks.
          </p>
          <div className="row">
            {qboConnected ? (
              <form action={sendToQuickBooks}>
                <input type="hidden" name="back" value="/subs" />
                <button className="btn primary">Send to QuickBooks and check payments</button>
              </form>
            ) : (
              <>
                <a className="btn primary" href="/exports/qbo-bills">Download bills for QuickBooks (CSV)</a>
                {toQbo.length > 0 && (
                  <form action={markExportedAsSent}>
                    <input type="hidden" name="back" value="/subs" />
                    <button className="btn small">I imported these, don&apos;t list them again</button>
                  </form>
                )}
              </>
            )}
          </div>
          {!qboConnected && (
            <p className="small muted" style={{ margin: 0 }}>
              In QuickBooks: Settings → Import data → Bills, then pick this file. Once QuickBooks is connected, this becomes one button and payments made there come back here by themselves.
            </p>
          )}
        </section>
      )}

      <h2>Invoices to approve or pay</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        Open each PDF, untick anything that&apos;s wrong, then approve the rest in one click.
      </p>
      <section className="card">
        <SubInvoiceTable invoices={waiting} back="/subs" docs={docs} showSub showJob bulk />
      </section>

      {billable.length > 0 && (
        <details className="card">
          <summary>Drop in an invoice a sub emailed you</summary>
          <form action={enterInvoice} className="stack" style={{ marginTop: "0.75rem" }}>
            <input type="hidden" name="back" value="/subs" />
            <div className="form-grid">
              <label className="wide">
                Sub, job and contract
                <select name="subcontract_id" required defaultValue="">
                  <option value="" disabled>Pick one…</option>
                  {billable.map((c) => (
                    <option key={c.id} value={c.id}>
                      {subName.get(c.sub_id)} · {jobName.get(c.project_id)}: {c.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>Invoice #<input name="invoice_no" /></label>
              <label>Date<input name="invoice_date" type="date" /></label>
              <label>Amount<input name="amount" inputMode="decimal" required /></label>
              <label className="wide">PDF or photo<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
            </div>
            <div><button className="btn primary">Add invoice</button></div>
          </form>
        </details>
      )}

      <h2>All subs</h2>
      <section className="card table-wrap">
        {list.length === 0 ? (
          <p className="muted">No subs yet. Add one below.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Trade</th>
                <th>Contact</th>
                <th className="right">Contracts</th>
                <th className="right">Billed</th>
                <th className="right">Paid</th>
                <th className="right">Left to bill</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => {
                const l = ledger(
                  cs.filter((c) => c.sub_id === s.id),
                  inv.filter((i) => i.sub_id === s.id),
                );
                return (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/subs/${s.id}`}>{s.name}</Link>
                      {loggedIn.has(s.id) && <span className="small muted"> · has logged in</span>}
                    </td>
                    <td>{s.trade ?? "—"}</td>
                    <td className="small">
                      {[s.contact_name, s.email, s.phone].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="right">{money(l.contract)}</td>
                    <td className="right">{money(l.billed)}</td>
                    <td className="right">{money(l.paid)}</td>
                    <td className="right">{money(l.remaining)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <form action={saveSub} className="card stack">
        <h2 style={{ margin: 0 }}>Add a sub</h2>
        <div className="form-grid">
          <label>Company name<input name="name" required /></label>
          <label>Trade<input name="trade" placeholder="e.g. Plumbing" /></label>
          <label>Contact person<input name="contact_name" /></label>
          <label>Email<input name="email" type="email" /></label>
          <label>Phone<input name="phone" /></label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          With an email, the sub can sign in with that address to see the scopes you invite them to, send bids and
          invoices, and see their own ledger. They never see your budget or other subs&apos; prices.
        </p>
        <div>
          <button className="btn primary">Add sub</button>
        </div>
      </form>
    </>
  );
}
