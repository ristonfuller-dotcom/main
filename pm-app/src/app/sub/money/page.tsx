import Link from "next/link";
import { date, money } from "@/lib/format";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL } from "@/lib/subs";
import { loadPortal } from "@/lib/sub-portal";
import { docsForInvoices } from "@/lib/files";
import { DocLinks } from "@/components/DocLinks";
import { WaiversNeeded } from "@/components/WaiversNeeded";
import { sendInvoice, sendWaiver, signWaiver } from "../actions";
import { PayMethodCard } from "@/components/PayMethodCard";
import { achArrivesBy } from "@/lib/ach";

export const metadata = { title: "Money" };

/** Lien waivers to sign, send an invoice, and every invoice with where it stands. */
export default async function SubMoneyPage({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string; waiver?: string; pay?: string }> }) {
  const { error, sent, waiver, pay } = await searchParams;
  const p = await loadPortal();
  const docs = await docsForInvoices(p.supabase, p.invoices.slice(0, 50).map((i) => i.id));
  const t = p.totals;
  return (
    <>
      <h1>Money</h1>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Invoice sent. Now sign the lien waiver we filled in from it (just below) so it can be paid.</p>}
      {waiver && <p className="success">Thanks, your lien waiver is in.</p>}
      {pay === "ach" && <p className="success">Got it: direct deposit. Watch your email for a secure form from QuickBooks (Intuit) to add your bank.</p>}
      {pay === "check" && <p className="success">Got it: you&apos;ll be paid by check.</p>}
      {pay === "ready" && <p className="success">Thanks. Your next payment goes straight to your bank.</p>}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(t.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(t.billed)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(t.paid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(t.remaining)}</div></div>
      </div>

      <WaiversNeeded invoices={p.invoices} back="/sub/money" action={sendWaiver} signAction={signWaiver} titles={p.contractTitle} />

      <section className="card stack" id="invoice">
        <h2 style={{ margin: 0 }}>Send an invoice</h2>
        {p.paper.blocked ? (
          <div className="banner-bad" style={{ margin: 0 }}>
            <div className="banner-title">🔒 Locked: your paperwork isn&apos;t up to date</div>
            <div>Still needed: {p.paper.missing.join("; ")}. Fix it and this form opens right away.</div>
            <Link className="btn primary" href="/sub/paperwork">Update my paperwork</Link>
          </div>
        ) : p.billable.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {p.toSign.length ? "Sign your contract first (see Home), then you can bill against it." : "Nothing to bill right now. You can bill once you have a signed contract with money left on it."}
          </p>
        ) : (
          <form action={sendInvoice} className="stack">
            <input type="hidden" name="back" value="/sub/money" />
            <div className="form-grid">
              <label className="wide">
                Job and contract
                <select name="subcontract_id" required defaultValue={p.billable.length === 1 ? p.billable[0].c.id : ""}>
                  {p.billable.length > 1 && <option value="" disabled>Pick one…</option>}
                  {p.billable.map(({ c, left }) => (
                    <option key={c.id} value={c.id}>
                      {p.jobName.get(c.project_id)}: {c.title} ({money(left)} left)
                    </option>
                  ))}
                </select>
              </label>
              <label>Your invoice #<input name="invoice_no" required autoComplete="off" /></label>
              <label>Amount<input name="amount" inputMode="decimal" required placeholder="$" /></label>
              <label className="wide">Your invoice (PDF or photo)<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required /></label>
            </div>
            <details>
              <summary className="small">Add dates or a note (optional)</summary>
              <div className="form-grid" style={{ marginTop: 8 }}>
                <label>Invoice date<input name="invoice_date" type="date" /></label>
                <label>Due date<input name="due_date" type="date" /></label>
                <label>Work from<input name="period_from" type="date" /></label>
                <label>Work to<input name="period_to" type="date" /></label>
                <label className="wide">What it covers<input name="description" placeholder="e.g. Rough-in complete" /></label>
                <label className="wide">Lien waiver you already signed on paper (if any)<input name="waiver" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
              </div>
            </details>
            <div><button className="btn primary">Send invoice</button></div>
            <p className="small muted" style={{ margin: 0 }}>Next you sign a lien waiver we fill in from this invoice. Then it goes Waiting for approval, Approved, Paid.</p>
          </form>
        )}
      </section>

      <PayMethodCard me={p.pay} />

      <h2>My invoices</h2>
      {p.invoices.length === 0 ? (
        <section className="card"><p className="muted" style={{ margin: 0 }}>No invoices yet.</p></section>
      ) : (
        <ul className="item-cards">
          {p.invoices.slice(0, 50).map((i) => (
            <li key={i.id} className="card">
              <div className="item-head">
                <div>
                  <Link href={`/sub/contracts/${i.subcontract_id}`} className="item-title">Invoice #{i.invoice_no ?? "—"}</Link>
                  <div className="small muted">{p.contractTitle.get(i.subcontract_id)} · {date(i.invoice_date)}</div>
                </div>
                <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
              </div>
              <div className="item-facts small">
                <span>Amount <strong>{money(i.amount)}</strong></span>
                {i.status === "paid" &&
                  (i.paid_method === "ach" && i.paid_date ? (
                    <span>Direct deposit {date(i.paid_date)} · in your bank by {date(achArrivesBy(i.paid_date))}</span>
                  ) : (
                    <span>Paid {date(i.paid_date)}{i.paid_ref ? ` (${i.paid_ref})` : ""}</span>
                  ))}
                {i.status === "rejected" && i.reject_reason && <span className="late">Sent back: {i.reject_reason}</span>}
                <DocLinks docs={docs.get(i.id)} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
