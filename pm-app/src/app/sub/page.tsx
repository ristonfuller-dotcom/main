import Link from "next/link";
import { requireSub } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { sendInvoice } from "./actions";
import { docsForInvoices } from "@/lib/files";
import { DocLinks } from "@/components/DocLinks";
import { BID_STATUS_LABEL, INVOICE_BADGE, INVOICE_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";

export const metadata = { title: "My work" };

export default async function SubHome({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string }> }) {
  const { error, sent } = await searchParams;
  await requireSub();
  const supabase = await createClient();
  // Row-level security limits every query here to this sub's own rows.
  const [{ data: scopes }, { data: bids }, { data: contracts }, { data: invoices }, { data: jobs }] = await Promise.all([
    supabase.from("scopes").select("id, project_id, title, bid_due, status").order("bid_due"),
    supabase.from("sub_bids").select("scope_id, amount, status"),
    supabase.from("subcontracts").select("*").order("created_at"),
    supabase.from("sub_invoices").select("*").order("invoice_date", { ascending: false }),
    supabase.rpc("sub_projects"),
  ]);
  const jobName = new Map(((jobs as { id: string; name: string }[] | null) ?? []).map((j) => [j.id, j.name]));
  const myBid = new Map((bids ?? []).map((b) => [b.scope_id as string, b]));
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const total = ledger(cs, inv);
  const docs = await docsForInvoices(supabase, inv.slice(0, 10).map((i) => i.id));
  const open = cs.filter((c) => ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining > 0);
  const openScopes = (scopes ?? []).filter((s) => s.status === "bidding" || myBid.has(s.id as string));

  return (
    <>
      <h1>My work</h1>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Invoice sent. You&apos;ll see it change to Approved, then Paid.</p>}
      {open.length > 0 && (
        <form action={sendInvoice} className="card stack">
          <h2 style={{ margin: 0 }}>Send an invoice</h2>
          <input type="hidden" name="back" value="home" />
          <div className="form-grid">
            <label className="wide">
              Job and contract
              <select name="subcontract_id" required defaultValue={open.length === 1 ? open[0].id : ""}>
                {open.length > 1 && <option value="" disabled>Pick one…</option>}
                {open.map((c) => (
                  <option key={c.id} value={c.id}>
                    {jobName.get(c.project_id)}: {c.title} (left {money(ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining)})
                  </option>
                ))}
              </select>
            </label>
            <label>Invoice #<input name="invoice_no" /></label>
            <label>Date<input name="invoice_date" type="date" /></label>
            <label>Amount<input name="amount" inputMode="decimal" required /></label>
            <label className="wide">What it covers<input name="description" placeholder="e.g. Rough-in complete" /></label>
            <label className="wide">Your invoice (PDF or photo)<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required /></label>
          </div>
          <div><button className="btn primary">Send invoice</button></div>
        </form>
      )}
      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(total.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(total.billed)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(total.paid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(total.remaining)}</div></div>
      </div>

      <h2>Asked to bid</h2>
      <section className="card table-wrap">
        {openScopes.length === 0 ? (
          <p className="muted">Nothing to bid on right now.</p>
        ) : (
          <table>
            <thead><tr><th>Job</th><th>Scope</th><th>Bids due</th><th className="right">Your price</th><th>Status</th></tr></thead>
            <tbody>
              {openScopes.map((s) => {
                const b = myBid.get(s.id as string);
                return (
                  <tr key={s.id as string}>
                    <td>{jobName.get(s.project_id as string)}</td>
                    <td><Link href={`/sub/scopes/${s.id}`}>{s.title as string}</Link></td>
                    <td className="nowrap">{date(s.bid_due as string | null)}</td>
                    <td className="right">{b ? money(b.amount as number) : "—"}</td>
                    <td>{b ? BID_STATUS_LABEL[b.status as string] : s.status === "bidding" ? "Waiting for your price" : "Closed"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <h2>My contracts</h2>
      <section className="card table-wrap">
        {cs.length === 0 ? (
          <p className="muted">No contracts yet.</p>
        ) : (
          <table>
            <thead><tr><th>Job</th><th>Work</th><th className="right">Contract</th><th className="right">Billed</th><th className="right">Paid</th><th className="right">Left</th></tr></thead>
            <tbody>
              {cs.map((c) => {
                const l = ledger([c], inv.filter((i) => i.subcontract_id === c.id));
                return (
                  <tr key={c.id}>
                    <td>{jobName.get(c.project_id)}</td>
                    <td><Link href={`/sub/contracts/${c.id}`}>{c.title}</Link></td>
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

      {inv.length > 0 && (
        <>
          <h2>Recent invoices</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Job</th><th>Invoice</th><th className="right">Amount</th><th>Status</th></tr></thead>
              <tbody>
                {inv.slice(0, 10).map((i) => (
                  <tr key={i.id}>
                    <td className="nowrap">{date(i.invoice_date)}</td>
                    <td>{jobName.get(i.project_id)}</td>
                    <td><Link href={`/sub/contracts/${i.subcontract_id}`}>{i.invoice_no ?? "—"}</Link><DocLinks docs={docs.get(i.id)} /></td>
                    <td className="right">{money(i.amount)}</td>
                    <td><span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </>
  );
}
