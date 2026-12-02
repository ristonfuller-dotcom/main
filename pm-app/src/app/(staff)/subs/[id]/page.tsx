import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { SubInvoiceTable } from "@/components/SubInvoiceTable";
import { docsForInvoices } from "@/lib/files";
import { deleteSub, enterInvoice, saveSub } from "../actions";

export const metadata = { title: "Sub" };

export default async function SubPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: sub } = await supabase.from("subs").select("*").eq("id", id).maybeSingle();
  if (!sub) notFound();
  const [{ data: contracts }, { data: invoices }, { data: bids }, { data: projects }, { data: scopes }] = await Promise.all([
    supabase.from("subcontracts").select("*").eq("sub_id", id).order("created_at"),
    supabase.from("sub_invoices").select("*").eq("sub_id", id).order("invoice_date", { ascending: false }),
    supabase.from("sub_bids").select("id, scope_id, amount, status, submitted_at").eq("sub_id", id).order("submitted_at", { ascending: false }),
    supabase.from("projects").select("id, name"),
    supabase.from("scopes").select("id, title, project_id"),
  ]);
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const docs = await docsForInvoices(supabase, inv.map((i) => i.id));
  const jobName = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const scope = new Map((scopes ?? []).map((s) => [s.id as string, s as { id: string; title: string; project_id: string }]));
  const contractTitle = new Map(cs.map((c) => [c.id, c.title]));
  const total = ledger(cs, inv);
  const back = `/subs/${id}`;

  return (
    <>
      <div className="crumbs">
        <Link href="/subs">Subs</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{sub.name as string}</h1>
          <div className="muted small">{[sub.trade, sub.contact_name, sub.email, sub.phone].filter(Boolean).join(" · ")}</div>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(total.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(total.billed)}</div></div>
        <div className="stat"><div className="label">Paid</div><div className="value">{money(total.paid)}</div></div>
        <div className="stat"><div className="label">Waiting</div><div className="value">{money(total.waiting)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(total.remaining)}</div></div>
      </div>

      <h2>Contracts</h2>
      <section className="card table-wrap">
        {cs.length === 0 ? (
          <p className="muted">No contracts yet. Award them a bid on a job&apos;s Subs and scopes tab.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Job</th>
                <th>Work</th>
                <th className="right">Contract</th>
                <th className="right">Billed</th>
                <th className="right">Paid</th>
                <th className="right">Left</th>
              </tr>
            </thead>
            <tbody>
              {cs.map((c) => {
                const l = ledger([c], inv.filter((i) => i.subcontract_id === c.id));
                return (
                  <tr key={c.id}>
                    <td><Link href={`/projects/${c.project_id}/scopes`}>{jobName.get(c.project_id)}</Link></td>
                    <td>{c.title}</td>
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

      <h2>Invoices</h2>
      <section className="card stack">
        <SubInvoiceTable invoices={inv.map((i) => ({ ...i, jobName: jobName.get(i.project_id), contractTitle: contractTitle.get(i.subcontract_id) }))} back={back} docs={docs} showJob bulk />
        {cs.length > 0 && (
          <form action={enterInvoice} className="row">
            <input type="hidden" name="back" value={back} />
            <select name="subcontract_id" aria-label="Contract" required>
              {cs.map((c) => (
                <option key={c.id} value={c.id}>{jobName.get(c.project_id)}: {c.title}</option>
              ))}
            </select>
            <input name="invoice_no" placeholder="Invoice #" style={{ width: 100 }} />
            <input name="invoice_date" type="date" aria-label="Invoice date" />
            <input name="amount" inputMode="decimal" placeholder="Amount" required style={{ width: 110 }} />
            <input name="description" placeholder="What it covers" />
            <input name="file" type="file" accept="application/pdf,image/jpeg,image/png" aria-label="Invoice PDF" />
            <button className="btn">Add invoice</button>
          </form>
        )}
      </section>

      {(bids ?? []).length > 0 && (
        <>
          <h2>Bids</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Job</th><th>Scope</th><th className="right">Price</th><th>Status</th></tr></thead>
              <tbody>
                {(bids ?? []).map((b) => {
                  const s = scope.get(b.scope_id as string);
                  return (
                    <tr key={b.id as string}>
                      <td className="nowrap">{date(b.submitted_at as string)}</td>
                      <td>{s ? jobName.get(s.project_id) : "—"}</td>
                      <td>{s ? <Link href={`/projects/${s.project_id}/scopes/${s.id}`}>{s.title}</Link> : "—"}</td>
                      <td className="right">{money(b.amount as number)}</td>
                      <td>{BID_STATUS_LABEL[b.status as string]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </>
      )}

      <details className="card">
        <summary>Edit sub</summary>
        <form action={saveSub} className="stack" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={id} />
          <div className="form-grid">
            <label>Company name<input name="name" required defaultValue={sub.name as string} /></label>
            <label>Trade<input name="trade" defaultValue={(sub.trade as string) ?? ""} /></label>
            <label>Contact person<input name="contact_name" defaultValue={(sub.contact_name as string) ?? ""} /></label>
            <label>Email<input name="email" type="email" defaultValue={(sub.email as string) ?? ""} /></label>
            <label>Phone<input name="phone" defaultValue={(sub.phone as string) ?? ""} /></label>
            <label className="wide">Notes<textarea name="notes" defaultValue={(sub.notes as string) ?? ""} /></label>
          </div>
          <div><button className="btn primary">Save</button></div>
        </form>
      </details>
      <details className="card">
        <summary>Delete sub</summary>
        <form action={deleteSub} style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={id} />
          <button className="btn danger">Delete {sub.name as string}</button>
        </form>
      </details>
    </>
  );
}
