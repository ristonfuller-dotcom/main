import { ContractChanges, changesTotal, type ContractChange } from "@/components/ContractChanges";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { sendInvoice, sendWaiver, signWaiver, signContract } from "../../actions";
import { loadContract } from "@/lib/contract";
import { ContractDoc } from "@/components/ContractDoc";
import { needsSignature } from "@/lib/subs";
import { WaiversNeeded } from "@/components/WaiversNeeded";
import { requireSub } from "@/lib/auth";
import { paperworkStatus } from "@/lib/sub-paperwork";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { docsForInvoices } from "@/lib/files";
import { DocLinks } from "@/components/DocLinks";
import { achArrivesBy } from "@/lib/ach";

export const metadata = { title: "My contract" };

export default async function SubContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; sent?: string; signed?: string; waiver?: string }>;
}) {
  const { id } = await params;
  const { error, sent, signed, waiver } = await searchParams;
  const supabase = await createClient();
  const { data: c } = await supabase.from("subcontracts").select("*").eq("id", id).maybeSingle();
  if (!c) notFound();
  const contract = c as Subcontract;
  const [{ data: invoices }, { data: jobs }] = await Promise.all([
    supabase.from("sub_invoices").select("*").eq("subcontract_id", id).order("invoice_date"),
    supabase.rpc("sub_projects"),
  ]);
  const inv = (invoices ?? []) as SubInvoice[];
  const docs = await docsForInvoices(supabase, inv.map((i) => i.id));
  const job = ((jobs as { id: string; name: string; address: string | null }[] | null) ?? []).find((j) => j.id === contract.project_id);
  const l = ledger([contract], inv);
  const me = await requireSub();
  const paper = await paperworkStatus(supabase, me.sub_id);
  const view = await loadContract(supabase, id);
  const { data: changeRows } = await supabase.rpc("sub_contract_changes", { p_contract: id });
  const changes = (changeRows ?? []) as ContractChange[];
  const unsigned = needsSignature(contract);
  let running = 0;

  return (
    <>
      <div className="crumbs"><Link href="/sub/jobs">Jobs</Link></div>
      <h1>{contract.title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>{job?.name}{job?.address ? ` · ${job.address}` : ""}</p>
      {error && <p className="error">{error}</p>}
      <PaperworkRule />
      {sent && <p className="success">Invoice sent. Sign the lien waiver we filled in from it (below) so it can be paid. You&apos;ll see it change to Approved, then Paid.</p>}
      {signed && <p className="success">Thanks, your contract is signed. You can send invoices now.</p>}
      {waiver && <p className="success">Thanks, your lien waiver is in.</p>}
      {unsigned && (
        <div className="banner-bad">
          <div className="banner-title">Please sign your contract</div>
          <div>Read it below and sign at the bottom. You can send invoices once it&apos;s signed.</div>
          <a className="btn primary" href="#sign">Go to the signature</a>
        </div>
      )}
      <WaiversNeeded invoices={inv} back={`/sub/contracts/${id}`} action={sendWaiver} signAction={signWaiver} titles={new Map([[contract.id, contract.title]])} />

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contract</div><div className="value">{money(l.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(l.billed)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(l.paid)}</div></div>
        <div className="stat"><div className="label">Not paid yet</div><div className="value">{money(l.unpaid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(l.remaining)}</div></div>
      </div>

      <h2>Ledger</h2>
      <section className="card table-wrap">
        {inv.length === 0 ? (
          <p className="muted">No invoices yet.</p>
        ) : (
          <table>
            <thead><tr><th>Date</th><th>Invoice</th><th>Description</th><th className="right">Amount</th><th className="right">Billed to date</th><th>Status</th></tr></thead>
            <tbody>
              {inv.map((i) => {
                if (i.status !== "rejected") running += Number(i.amount);
                return (
                  <tr key={i.id}>
                    <td className="nowrap">{date(i.invoice_date)}</td>
                    <td>{i.invoice_no ?? "—"}<DocLinks docs={docs.get(i.id)} /></td>
                    <td>
                      {i.description ?? ""}
                      {i.status === "rejected" && i.reject_reason ? <div className="small muted">Rejected: {i.reject_reason}</div> : null}
                    </td>
                    <td className="right">{money(i.amount)}</td>
                    <td className="right">{money(running)}</td>
                    <td>
                      <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                      {i.status === "paid" && i.paid_date ? (
                        <div className="small muted">
                          {i.paid_method === "ach" ? `Direct deposit ${date(i.paid_date)} · in your bank by ${date(achArrivesBy(i.paid_date))}` : date(i.paid_date)}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <ContractChanges amount={Number(contract.amount)} rows={changes} />
      {view && <ContractDoc c={{ ...view, amount: Math.round((view.amount - changesTotal(changes)) * 100) / 100 }} />}
      {unsigned && (
        <form action={signContract} className="card stack" id="sign">
          <h2 style={{ margin: 0 }}>Sign this contract</h2>
          <input type="hidden" name="contract_id" value={id} />
          <label className="check"><input type="checkbox" name="agree" /> I read this contract and agree to it for my company.</label>
          <label>Type your full name to sign<input name="signed_name" required autoComplete="name" /></label>
          <div><button className="btn primary">Sign contract</button></div>
        </form>
      )}

      {l.remaining > 0 && !unsigned && paper.blocked && (
        <div className="banner-bad">
          <div className="banner-title">Send an invoice: locked</div>
          <div>Your paperwork isn&apos;t complete yet ({paper.missing.join("; ")}). Update it and this form opens right away.</div>
          <a className="btn primary" href="/sub/paperwork">Update my paperwork</a>
        </div>
      )}
      {l.remaining > 0 && !unsigned && !paper.blocked && (
        <form action={sendInvoice} className="card stack">
          <h2 style={{ margin: 0 }}>Send an invoice</h2>
          <input type="hidden" name="subcontract_id" value={id} />
          <div className="form-grid">
            <label>Invoice #<input name="invoice_no" required /></label>
            <label>Invoice date<input name="invoice_date" type="date" /></label>
            <label>Due date<input name="due_date" type="date" /></label>
            <label>Work from<input name="period_from" type="date" /></label>
            <label>Work to<input name="period_to" type="date" /></label>
            <label>Amount<input name="amount" inputMode="decimal" required placeholder={`Up to ${money(l.remaining)}`} /></label>
            <label className="wide">What it covers<input name="description" placeholder="e.g. Rough-in complete" /></label>
            <label className="wide">Your invoice (PDF or photo)<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required /></label>
          </div>
          <div><button className="btn primary">Send invoice</button></div>
        </form>
      )}
    </>
  );
}
