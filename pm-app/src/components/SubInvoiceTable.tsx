import { Fragment, type ReactNode } from "react";
import { approveInvoice, approveInvoices, markInvoicePaid, payInvoices, paymentCameBack, rejectInvoice, saveInvoiceDetails, saveInvoiceSplit, saveWaiver, supplierWaiver } from "@/app/(staff)/subs/actions";
import { date, money, todayLocal } from "@/lib/format";
import type { DocLink } from "@/lib/files";
import { ExtraNote } from "./ExtraNote";
import { DocLinks } from "./DocLinks";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL, WAIVER_LABEL, type SubInvoice } from "@/lib/subs";
import { PAY_STEPS } from "@/lib/pay-check";
import { TradeRows } from "./TradeRows";
import type { SupplierWaiver } from "@/lib/waivers";

type Row = SubInvoice & { subName?: string; jobName?: string; contractTitle?: string; madeOutTo?: { owner: string | null; address: string | null } };

/** The invoice should carry the property's owner and address. Worth a look, never a reason to stop. */
function madeOutNotes(i: Row): string[] {
  const { owner, address } = i.madeOutTo ?? { owner: null, address: null };
  return (i.made_out_missing ?? []).flatMap((m) =>
    m === "owner" ? (owner ? [`The invoice doesn't show ${owner}, the property owner.`] : []) : address ? [`The invoice doesn't show the job's address, ${address}.`] : [],
  );
}

/**
 * Sub invoices for staff: open the PDF, approve or reject one at a time, or
 * tick several and approve (or pay) them all at once.
 */
export function SubInvoiceTable({
  invoices,
  back,
  docs,
  showSub,
  showJob,
  bulk,
  formKey,
  blockers,
  achSubs,
  extraSoFar,
  suppliers,
}: {
  invoices: Row[];
  back: string;
  docs?: Map<string, DocLink[]>;
  showSub?: boolean;
  showJob?: boolean;
  bulk?: boolean;
  /** Tells two tables on one page apart. */
  formKey?: string;
  /** The pay checklist: what's still missing per approved invoice. */
  blockers?: Map<string, string[]>;
  /** Subs whose bank is in QuickBooks: pay them by ACH in Bill Pay. */
  achSubs?: Set<string>;
  /** Extra work already on the contract or asked about, for bills with more of it. */
  extraSoFar?: Map<string, string>;
  /** Waivers needed from the subs' own suppliers, by bill. */
  suppliers?: Map<string, SupplierWaiver[]>;
}) {
  if (!invoices.length) return <p className="muted">No invoices here.</p>;
  const formId = `bulk-${back.replace(/\W/g, "")}${formKey ?? ""}`;
  const today = todayLocal();
  const toApprove = invoices.filter((i) => i.status === "submitted");
  const toPay = invoices.filter((i) => i.status === "approved");
  const blocked = (i: SubInvoice) => i.status === "approved" && (blockers?.get(i.id)?.length ?? 0) > 0;
  // Extra work is a yes of its own, so it never rides along in "Approve ticked" unless it's ticked by hand.
  const hasExtra = (i: SubInvoice) => i.status === "submitted" && Number(i.extra_amount ?? 0) > 0;
  // Same when the split by trade has something to look at first.
  const toCheck = (i: Row) => (i.status === "submitted" ? [...madeOutNotes(i), ...(i.split_note?.check ?? [])] : []);
  const payable = toPay.filter((i) => !blocked(i));
  const billFiles = (id: string) => docs?.get(id)?.filter((d) => d.doc_kind !== "waiver" && d.doc_kind !== "supplier_waiver");
  const cols = 7 + (bulk ? 1 : 0) + (showSub || showJob ? 1 : 0);
  const hidden = (id: string) => (
    <>
      <input type="hidden" name="invoice_id" value={id} />
      <input type="hidden" name="back" value={back} />
    </>
  );
  return (
    <>
      <div className="table-wrap">
        <table className="invoice-table">
          <thead>
            <tr>
              {bulk && <th aria-label="Select"></th>}
              <th>Date</th>
              {(showSub || showJob) && <th>{showSub && showJob ? "Sub and job" : showSub ? "Sub" : "Job"}</th>}
              <th>Invoice</th>
              <th>For</th>
              <th className="right">Amount</th>
              <th>Lien waiver</th>
              <th>Status</th>
              <th className="no-print"></th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((i) => (
              <Fragment key={i.id}>
              <tr>
                {bulk && (
                  <td>
                    {(i.status === "submitted" || i.status === "approved") && (
                      <input type="checkbox" name="invoice_ids" value={i.id} form={formId} defaultChecked={!blocked(i) && !hasExtra(i) && !toCheck(i).length} disabled={blocked(i)} aria-label="Select invoice" />
                    )}
                  </td>
                )}
                <td className="nowrap">
                  {date(i.invoice_date)}
                  {i.due_date ? (
                    <div className={`small${i.status !== "paid" && i.status !== "rejected" && i.due_date < today ? " error" : " muted"}`}>
                      Due {date(i.due_date)}
                    </div>
                  ) : null}
                </td>
                {(showSub || showJob) && (
                  <td>
                    {showSub ? i.subName : i.jobName}
                    {showSub && showJob ? <div className="small muted">{i.jobName}</div> : null}
                    {showSub && i.status === "approved" && achSubs?.has(i.sub_id) ? <div><span className="badge signed">ACH</span></div> : null}
                  </td>
                )}
                <td>
                  {i.invoice_no ?? "—"}
                  <DocLinks docs={billFiles(i.id)} />
                  {docs && !billFiles(i.id)?.length && !i.is_retainage_release ? <div className="small muted">No PDF</div> : null}
                </td>
                <td>
                  {i.contractTitle}
                  {i.description ? <div className="small muted">{i.description}</div> : null}
                  {!hasExtra(i) && <ExtraNote i={i} />}
                  {i.period_from || i.period_to ? (
                    <div className="small muted">
                      Work {i.period_from ? date(i.period_from) : "…"} to {i.period_to ? date(i.period_to) : "…"}
                    </div>
                  ) : null}
                  {i.notes ? <div className="small">📝 {i.notes}</div> : null}
                  <details className="no-print">
                    <summary className="small">Details and notes</summary>
                    <form action={saveInvoiceDetails} className="stack" style={{ marginTop: 4, minWidth: 240 }}>
                      {hidden(i.id)}
                      <label className="small">Invoice #<input name="invoice_no" defaultValue={i.invoice_no ?? ""} /></label>
                      <label className="small">Invoice date<input name="invoice_date" type="date" defaultValue={i.invoice_date} /></label>
                      <label className="small">Due date<input name="due_date" type="date" defaultValue={i.due_date ?? ""} /></label>
                      <label className="small">Work from<input name="period_from" type="date" defaultValue={i.period_from ?? ""} /></label>
                      <label className="small">Work to<input name="period_to" type="date" defaultValue={i.period_to ?? ""} /></label>
                      <label className="small">What it covers<input name="description" defaultValue={i.description ?? ""} /></label>
                      <label className="small">Your notes (not shown to the sub)<textarea name="notes" rows={2} defaultValue={i.notes ?? ""} /></label>
                      {(i.status === "submitted" || i.status === "approved") && !i.is_retainage_release && (
                        <>
                          <input type="hidden" name="has_final" value="1" />
                          <label className="check small"><input type="checkbox" name="is_final" defaultChecked={!!i.is_final} /> Last payment on this contract (uses the final waiver)</label>
                        </>
                      )}
                      <button className="btn small">Save</button>
                    </form>
                  </details>
                  {i.split?.map((p, n) => <div key={n} className="small">{p.account ?? "Contract's trade"}: {money(p.amount)}</div>)}
                  {i.split && i.split_note?.from === "pdf" && <div className="small muted">Split read from the sub&apos;s invoice.</div>}
                  {toCheck(i).length > 0 && (
                    <div className="small" style={{ marginTop: 4 }}>
                      <strong>Check before approving:</strong>
                      <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>{toCheck(i).map((t) => <li key={t}>{t}</li>)}</ul>
                    </div>
                  )}
                  {i.status === "submitted" && !i.made_out_missing && i.madeOutTo?.owner && (
                    <div className="small muted">Should be made out to {[i.madeOutTo.owner, i.madeOutTo.address].filter(Boolean).join(", ")}</div>
                  )}
                  {(i.status === "submitted" || i.status === "approved") && !i.is_retainage_release && (
                    <details className="no-print">
                      <summary className="small">{i.split ? "Change the split" : "Split by trade"}</summary>
                      <form action={saveInvoiceSplit} className="stack" style={{ marginTop: 4, minWidth: 240 }}>
                        {hidden(i.id)}
                        <div className="small muted">For a bill that covers more than one trade. Leave one amount blank and it gets the rest of {money(i.amount)}.</div>
                        <TradeRows parts={i.split} />
                        <button className="btn small">Save split</button>
                      </form>
                    </details>
                  )}
                  {i.status === "rejected" && i.reject_reason ? <div className="small muted">Rejected: {i.reject_reason}</div> : null}
                </td>
                <td className="right">
                  {money(i.amount)}
                  {Number(i.retainage_held ?? 0) > 0 && <div className="small muted">{money(i.retainage_held)} held</div>}
                  {i.is_retainage_release && <div className="small muted">Retainage release</div>}
                </td>
                <td>
                  <span className={`badge ${i.waiver_status && i.waiver_status !== "none" ? "signed" : i.status === "rejected" ? "draft" : "punch_list"}`}>
                    {WAIVER_LABEL[i.waiver_status ?? "none"]}
                  </span>
                  {i.is_final && <div className="small muted">Final payment</div>}
                  {docs?.get(i.id)?.filter((d) => d.doc_kind === "waiver").map((d) => (
                    <div key={d.id}>
                      <DocLinks docs={[d]} />
                      {d.note ? <div className="small"><strong>Sub kept:</strong> {d.note}</div> : null}
                    </div>
                  ))}
                  <SupplierList suppliers={suppliers?.get(i.id)} hidden={hidden(i.id)} open={i.status === "approved" || i.status === "submitted"} />
                  {i.status !== "rejected" && (
                    <details className="no-print">
                      <summary className="small">Add a paper one</summary>
                      <form action={saveWaiver} className="stack" style={{ marginTop: 4, minWidth: 200 }}>
                        {hidden(i.id)}
                        <div className="small muted">{i.status === "paid" ? "Unconditional, signed after the money cleared" : `Conditional${i.is_final ? ", final payment" : ""}, signed before payment`}</div>
                        <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" required aria-label="Signed waiver file" />
                        <button className="btn small">Save waiver</button>
                      </form>
                    </details>
                  )}
                </td>
                <td>
                  <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                  {i.status === "approved" && blockers?.has(i.id) && (
                    <div className="small" style={{ marginTop: 4, minWidth: 190 }}>
                      {blocked(i) ? <strong style={{ color: "var(--bad)" }}>Not ready to pay</strong> : <strong style={{ color: "var(--good)" }}>Ready to pay</strong>}
                      {PAY_STEPS.map((step) => {
                        const miss = blockers.get(i.id)!.find((b) => step.match.test(b));
                        if (step.onlyIfMissing && !miss) return null;
                        return (
                          <div key={step.label} style={{ color: miss ? "var(--bad)" : undefined }}>
                            {miss ? "✗" : "✓"} {miss && (step.label === "Paperwork current" || step.onlyIfMissing) ? miss : step.label}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {i.status === "paid" && i.paid_date ? <div className="small muted">{date(i.paid_date)}{i.paid_ref ? ` · ${i.paid_ref}` : i.paid_method === "ach" ? " · ACH" : ""}</div> : null}
                  {i.status === "approved" && i.payment_returned_at ? (
                    <div className="small error">Payment came back {date(i.payment_returned_at)}{i.payment_returned_note ? `: ${i.payment_returned_note}` : ""}. Pay it again.</div>
                  ) : null}
                </td>
                <td className="no-print">
                  <div className="row">
                    {i.status === "submitted" && !hasExtra(i) && (
                      <form action={approveInvoice}>
                        {hidden(i.id)}
                        <button className="btn small primary">Approve</button>
                      </form>
                    )}
                    {i.status === "approved" && !blocked(i) && (
                      <details>
                        <summary className="btn small">Mark paid</summary>
                        <form action={markInvoicePaid} className="stack" style={{ marginTop: 4, width: 150 }}>
                          {hidden(i.id)}
                          <input name="paid_date" type="date" aria-label="Date paid" />
                          <select name="paid_method" defaultValue="" aria-label="How it was paid">
                            <option value="">{achSubs?.has(i.sub_id) ? "ACH (their usual way)" : "Their usual way"}</option>
                            <option value="check">Check</option>
                            <option value="ach">ACH (QuickBooks Bill Pay)</option>
                          </select>
                          <input name="paid_ref" placeholder="Check # (optional)" aria-label="Check number" />
                          <button className="btn small primary">Paid</button>
                        </form>
                      </details>
                    )}
                    {i.status === "paid" && (
                      <details>
                        <summary className="small">Payment came back</summary>
                        <form action={paymentCameBack} className="stack" style={{ marginTop: 4, width: 220 }}>
                          {hidden(i.id)}
                          <div className="small">For a bounced check or a returned deposit. Every bill on that payment goes back to unpaid, the unconditional waiver is void, and the sub gets an email.</div>
                          <input name="note" maxLength={200} placeholder="What happened (the sub will see it)" aria-label="What happened" />
                          <button className="btn small danger">Yes, it came back</button>
                        </form>
                      </details>
                    )}
                    {(i.status === "submitted" || i.status === "approved") && (
                      <details>
                        <summary className="small">Reject</summary>
                        <form action={rejectInvoice} className="row" style={{ marginTop: 4 }}>
                          {hidden(i.id)}
                          <input name="reason" placeholder="Reason the sub will see" aria-label="Reason for rejecting" style={{ width: 160 }} />
                          <button className="btn small danger">Reject</button>
                        </form>
                      </details>
                    )}
                  </div>
                </td>
              </tr>
              {/* A bill with extra work is approved here: one yes for both parts, or only the contract part. */}
              {hasExtra(i) && (
                <tr className="extra-row no-print">
                  <td colSpan={cols}>
                    <ExtraNote i={i} />
                    {extraSoFar?.get(i.subcontract_id) ? <div className="small muted">{extraSoFar.get(i.subcontract_id)}</div> : null}
                    <div className="row" style={{ marginTop: 8, alignItems: "flex-start" }}>
                      <form action={approveInvoice}>
                        {hidden(i.id)}
                        <button className="btn small primary">Approve {Number(i.amount) > Number(i.extra_amount) ? "both" : "it"}, {money(i.amount)}</button>
                      </form>
                      {Number(i.amount) > Number(i.extra_amount) && (
                        <details>
                          <summary className="btn small">Approve {money(Number(i.amount) - Number(i.extra_amount))} without the extra</summary>
                          <form action={approveInvoice} className="row" style={{ marginTop: 6 }}>
                            {hidden(i.id)}
                            <input type="hidden" name="deny_extra" value="1" />
                            <input name="extra_reason" required placeholder="Why not (the sub will see it)" aria-label="Reason for not approving the extra" style={{ width: 240 }} />
                            <button className="btn small">Approve without it</button>
                          </form>
                        </details>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {bulk && (toApprove.length > 0 || payable.length > 0) && (
        <form id={formId} className="row no-print" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="back" value={back} />
          {toApprove.length > 0 && (
            <button className="btn primary" formAction={approveInvoices}>
              Approve ticked invoices
            </button>
          )}
          {payable.length > 0 && (
            <>
              <button className={`btn${toApprove.length ? "" : " primary"}`} formAction={payInvoices}>
                Mark ticked invoices paid
              </button>
              <input name="paid_date" type="date" aria-label="Date paid" />
              <select name="paid_method" defaultValue="" aria-label="How they were paid">
                <option value="">Each sub&apos;s usual way</option>
                <option value="check">Check</option>
                <option value="ach">ACH (QuickBooks Bill Pay)</option>
              </select>
              <input name="paid_ref" placeholder="Check # (optional)" aria-label="Check number" style={{ width: 150 }} />
            </>
          )}
          {toApprove.length > 0 && <span className="small muted">Approving adds each invoice to its job&apos;s costs.</span>}
        </form>
      )}
    </>
  );
}

/** Under the lien waiver: the sub's suppliers who sign one too. */
function SupplierList({ suppliers, hidden, open }: { suppliers?: SupplierWaiver[]; hidden: ReactNode; open: boolean }) {
  if (!suppliers) return null;
  return (
    <>
      {suppliers.map((s) => (
        <div key={s.id} className="small" style={{ marginTop: 4 }}>
          {s.document_id ? "✓ " : ""}{s.name}{Number(s.amount) > 0 ? ` ${money(s.amount)}` : ""}:{" "}
          {s.document_id ? (
            <a href={`/files/${s.document_id}`} target="_blank" rel="noopener noreferrer">supplier&apos;s waiver</a>
          ) : s.not_needed_at ? (
            <span className="muted">waiver not needed</span>
          ) : (
            <details className="no-print">
              <summary>no waiver yet</summary>
              <form action={supplierWaiver} className="stack" style={{ marginTop: 4, minWidth: 200 }}>
                {hidden}
                <input type="hidden" name="supplier_id" value={s.id} />
                <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" aria-label={`Waiver from ${s.name}`} />
                <div className="row">
                  <button className="btn small">Save</button>
                  <button className="btn small" name="skip" value="1">Not needed</button>
                </div>
              </form>
            </details>
          )}
        </div>
      ))}
      {open && (
        <details className="no-print">
          <summary className="small">Ask for a supplier&apos;s waiver</summary>
          <form action={supplierWaiver} className="stack" style={{ marginTop: 4, minWidth: 200 }}>
            {hidden}
            <input name="name" required maxLength={80} placeholder="Supplier's name" aria-label="Supplier's name" />
            <button className="btn small">Ask for it</button>
          </form>
        </details>
      )}
    </>
  );
}
