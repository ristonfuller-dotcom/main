import Link from "next/link";
import { date, money } from "@/lib/format";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL } from "@/lib/subs";
import { loadPortal, NO_PROPERTY } from "@/lib/sub-portal";
import { docsForInvoices } from "@/lib/files";
import { DocLinks } from "@/components/DocLinks";
import { WaiversNeeded } from "@/components/WaiversNeeded";
import { sendSupplierWaiver, sendWaiver, signWaiver } from "../actions";
import { SendInvoiceForm } from "@/components/SendInvoiceForm";
import { ExtraNote } from "@/components/ExtraNote";
import { AskExtra } from "@/components/ExtraRequests";
import { PayMethodCard } from "@/components/PayMethodCard";
import { achArrivesBy } from "@/lib/ach";

export const metadata = { title: "Money" };

/** Lien waivers to sign, send an invoice, and every invoice with where it stands. */
export default async function SubMoneyPage({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string; waiver?: string; pay?: string; asked?: string; back?: string }> }) {
  const { error, sent, waiver, pay, asked, back } = await searchParams;
  const p = await loadPortal();
  const docs = await docsForInvoices(p.supabase, p.invoices.slice(0, 50).map((i) => i.id));
  const t = p.totals;
  return (
    <>
      <h1>Money</h1>
      {error && <p className="error">{error}</p>}
      {sent === "signed" && <p className="success">Invoice sent and its lien waiver signed. We emailed you a copy. You&apos;ll see it change to Approved, then Paid.</p>}
      {sent === "1" && <p className="success">Invoice sent. If there&apos;s a lien waiver just below, sign it so the invoice can be paid.</p>}
      {waiver && <p className="success">Thanks, the lien waiver is in. Signed here? We emailed you a link to your copy.</p>}
      {asked && <p className="success">Request sent. You&apos;ll get an email with the answer.</p>}
      {back && <p className="success">Taken back. Nobody will act on it.</p>}
      {pay === "ach" && <p className="success">Got it: direct deposit. Watch your email for a secure form from QuickBooks (Intuit) to add your bank.</p>}
      {pay === "check" && <p className="success">Got it: you&apos;ll be paid by check.</p>}
      {pay === "ready" && <p className="success">Thanks. Your next payment goes straight to your bank.</p>}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(t.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(t.billed)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(t.paid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(t.remaining)}</div></div>
      </div>

      <WaiversNeeded invoices={p.invoices} back="/sub/money" today={p.today} action={sendWaiver} signAction={signWaiver} supplierAction={sendSupplierWaiver} titles={p.contractTitle} signer={p.signer} />

      <section className="card stack" id="invoice">
        <h2 style={{ margin: 0 }}>Send an invoice</h2>
        {p.billingLocked ? (
          <div className="banner-bad" style={{ margin: 0 }}>
            <div className="banner-title">🔒 Locked: your paperwork isn&apos;t up to date</div>
            <div>Still needed: {p.paper.missing.join("; ")}. Fix it and this form opens right away.</div>
            <Link className="btn primary" href="/sub/paperwork">Update my paperwork</Link>
          </div>
        ) : p.signed.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {p.toSign.length ? "Sign your contract first (see Home), then you can bill against it." : "Nothing to bill right now. You can bill once you have a signed contract."}
          </p>
        ) : (
          <SendInvoiceForm contracts={p.signed.map(({ c, left }) => ({ id: c.id, label: `${p.jobName.get(c.project_id)}: ${c.title}`, left, ...(p.invoiceTo.get(c.project_id) ?? NO_PROPERTY) }))} back="/sub/money" min={p.supplierMin} signer={p.signer} />
        )}
      </section>

      <AskExtra contracts={p.signed.map(({ c }) => ({ id: c.id, label: `${p.jobName.get(c.project_id)}: ${c.title}` }))} requests={p.asks} files={p.askFiles} back="/sub/money" />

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
                  <Link href={`/sub/contracts/${i.subcontract_id}`} className="item-title">{i.is_retainage_release ? "Retainage" : `Invoice #${i.invoice_no ?? "—"}`}</Link>
                  <div className="small muted">{p.contractTitle.get(i.subcontract_id)} · {date(i.invoice_date)}</div>
                </div>
                <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
              </div>
              <div className="item-facts small">
                <span>Amount <strong>{money(i.amount)}</strong></span>
                <ExtraNote i={i} />
                {i.status === "paid" &&
                  (i.paid_method === "ach" && i.paid_date ? (
                    <span>Direct deposit {date(i.paid_date)} · in your bank by {date(achArrivesBy(i.paid_date))}</span>
                  ) : (
                    <span>Paid {date(i.paid_date)}{i.paid_ref ? ` (${i.paid_ref})` : ""}</span>
                  ))}
                {i.status === "approved" && i.payment_returned_at && <span className="late">The payment came back. You&apos;ll be paid again.</span>}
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
