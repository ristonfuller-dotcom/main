import { ContractChanges, type ContractChange } from "@/components/ContractChanges";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL, ledger, type ExtraRequest, type SubInvoice, type Subcontract } from "@/lib/subs";
import { answerChange, sendSupplierWaiver, sendWaiver, signWaiver, signContract } from "../../actions";
import { loadContract } from "@/lib/contract";
import { ContractDoc } from "@/components/ContractDoc";
import { needsSignature } from "@/lib/subs";
import { WaiversNeeded } from "@/components/WaiversNeeded";
import { requireSub } from "@/lib/auth";
import { loadPortal, NO_PROPERTY } from "@/lib/sub-portal";
import { paperworkStatus } from "@/lib/sub-paperwork";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { docsForInvoices } from "@/lib/files";
import type { ChangeToAnswer } from "@/lib/subs";
import { DocLinks } from "@/components/DocLinks";
import { SendInvoiceForm } from "@/components/SendInvoiceForm";
import { AskExtra, type ExtraFile } from "@/components/ExtraRequests";
import { ExtraNote } from "@/components/ExtraNote";
import { achArrivesBy } from "@/lib/ach";

export const metadata = { title: "My contract" };

export default async function SubContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; sent?: string; signed?: string; waiver?: string; asked?: string; back?: string; change?: string }>;
}) {
  const { id } = await params;
  const { error, sent, signed, waiver, asked, back, change } = await searchParams;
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
  const [me, portal] = await Promise.all([requireSub(), loadPortal()]);
  const paper = await paperworkStatus(supabase, me.sub_id);
  const view = await loadContract(supabase, id);
  const [{ data: changeRows }, { data: toAnswer }] = await Promise.all([
    supabase.rpc("sub_contract_changes", { p_contract: id }),
    supabase.rpc("sub_changes_to_answer"),
  ]);
  const wanted = ((toAnswer ?? []) as ChangeToAnswer[]).filter((x) => x.subcontract_id === id);
  const changes = (changeRows ?? []) as ContractChange[];
  const { data: asks } = await supabase.from("sub_extra_requests").select("*").eq("subcontract_id", id).neq("status", "withdrawn").order("created_at", { ascending: false });
  const { data: askFiles } = asks?.length
    ? await supabase.from("documents").select("id, file_name, extra_request_id").in("extra_request_id", asks.map((a) => a.id as string))
    : { data: [] };
  const unsigned = needsSignature(contract);
  let running = 0;

  return (
    <>
      <div className="crumbs"><Link href="/sub/jobs">Jobs</Link></div>
      <h1>{contract.title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>{job?.name}{job?.address ? ` · ${job.address}` : ""}</p>
      {error && <p className="error">{error}</p>}
      <PaperworkRule />
      {sent && <p className="success">{sent === "signed" ? "Invoice sent and its lien waiver signed. We emailed you a copy." : "Invoice sent. If there's a lien waiver below, sign it so the invoice can be paid."} You&apos;ll see it change to Approved, then Paid.</p>}
      {change && <p className="success">{change === "yes" ? "Thanks. The change is on your contract now." : "Got it. We'll be in touch about the change."}</p>}
      {signed && <p className="success">Thanks, your contract is signed. We emailed you a copy. {paper.blocked ? "Next, finish your paperwork so you can send invoices." : "You can send invoices now."}</p>}
      {waiver && <p className="success">Thanks, the lien waiver is in. Signed here? We emailed you a link to your copy.</p>}
      {asked && <p className="success">Request sent. You&apos;ll get an email with the answer.</p>}
      {back && <p className="success">Taken back. Nobody will act on it.</p>}
      {unsigned && (
        <div className="banner-bad">
          <div className="banner-title">Please sign your contract</div>
          <div>Read it below and sign at the bottom. You can send invoices once it&apos;s signed.</div>
          <a className="btn primary" href="#sign">Go to the signature</a>
        </div>
      )}
      {wanted.length > 0 && (
        <section className="card stack" id="changes">
          <h2 style={{ margin: 0 }}>Changes to your contract: yes or no?</h2>
          {wanted.map((w) => (
            <div key={w.id} className="notice">
              <strong>{w.title}: {Number(w.sub_change) > 0 ? "adds" : "takes off"} {money(Math.abs(Number(w.sub_change)))}</strong>
              {w.description ? <div className="small">{w.description}</div> : null}
              <div className="small muted">Your contract would go from {money(l.contract)} to {money(l.contract + Number(w.sub_change))}. It counts only if you agree.</div>
              <form action={answerChange} className="row" style={{ marginTop: 6 }}>
                <input type="hidden" name="contract_id" value={id} />
                <input type="hidden" name="change_id" value={w.id} />
                <input type="hidden" name="answer" value="yes" />
                <label>Type your full name to agree<input name="signed_name" required autoComplete="name" /></label>
                <button className="btn primary">I agree</button>
              </form>
              <details>
                <summary className="small">I don&apos;t agree</summary>
                <form action={answerChange} className="row" style={{ marginTop: 4 }}>
                  <input type="hidden" name="contract_id" value={id} />
                  <input type="hidden" name="change_id" value={w.id} />
                  <input type="hidden" name="answer" value="no" />
                  <input name="note" required placeholder="Say why" aria-label="Say why" />
                  <button className="btn small">Send</button>
                </form>
              </details>
            </div>
          ))}
        </section>
      )}
      <WaiversNeeded invoices={inv} back={`/sub/contracts/${id}`} today={todayLocal()} action={sendWaiver} signAction={signWaiver} supplierAction={sendSupplierWaiver} titles={new Map([[contract.id, contract.title]])} signer={portal.signer} />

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
                      <ExtraNote i={i} />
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
      {/* Once it's signed, the full contract folds up so invoices aren't at the bottom of a long page. */}
      {view && (
        <details open={unsigned} style={{ marginBottom: "1rem" }}>
          <summary className="btn">Read the contract</summary>
          <ContractDoc c={view} />
        </details>
      )}
      {view && <p className="no-print"><a className="btn" href={`/exports/contract/${id}`} target="_blank" rel="noopener noreferrer">Print or save a copy (PDF)</a></p>}
      {unsigned && (
        <form action={signContract} className="card stack" id="sign">
          <h2 style={{ margin: 0 }}>Sign this contract</h2>
          <input type="hidden" name="contract_id" value={id} />
          <input type="hidden" name="seen" value={view?.seen ?? ""} />
          <label className="check"><input type="checkbox" name="agree" required /> I read this contract, I agree to it, and I&apos;m allowed to sign for my company.</label>
          <label>Type your full name to sign<input name="signed_name" required autoComplete="name" /></label>
          <label>Your title<input name="signed_title" required placeholder="e.g. Owner" autoComplete="organization-title" /></label>
          <div><button className="btn primary">Sign contract</button></div>
        </form>
      )}

      {!unsigned && paper.blocked && (
        <div className="banner-bad">
          <div className="banner-title">Send an invoice: locked</div>
          <div>Your paperwork isn&apos;t complete yet ({paper.missing.join("; ")}). Update it and this form opens right away.</div>
          <a className="btn primary" href="/sub/paperwork">Update my paperwork</a>
        </div>
      )}
      {!unsigned && !paper.blocked && (
        <section className="card stack" id="invoice">
          <h2 style={{ margin: 0 }}>Send an invoice</h2>
          <SendInvoiceForm contracts={[{ id, label: contract.title, left: l.remaining, ...(portal.invoiceTo.get(contract.project_id) ?? NO_PROPERTY) }]} back={`/sub/contracts/${id}`} min={portal.supplierMin} signer={portal.signer} />
        </section>
      )}
      {!unsigned && (
        <AskExtra contracts={[{ id, label: contract.title }]} requests={(asks ?? []) as ExtraRequest[]} files={(askFiles ?? []) as ExtraFile[]} back={`/sub/contracts/${id}`} />
      )}
    </>
  );
}
