import { approveInvoice, approveInvoices, markInvoicePaid, payInvoices, rejectInvoice, saveWaiver } from "@/app/(staff)/subs/actions";
import { date, money } from "@/lib/format";
import type { DocLink } from "@/lib/files";
import { DocLinks } from "./DocLinks";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL, WAIVER_LABEL, type SubInvoice } from "@/lib/subs";

type Row = SubInvoice & { subName?: string; jobName?: string; contractTitle?: string };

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
}: {
  invoices: Row[];
  back: string;
  docs?: Map<string, DocLink[]>;
  showSub?: boolean;
  showJob?: boolean;
  bulk?: boolean;
  /** Tells two tables on one page apart. */
  formKey?: string;
}) {
  if (!invoices.length) return <p className="muted">No invoices here.</p>;
  const formId = `bulk-${back.replace(/\W/g, "")}${formKey ?? ""}`;
  const toApprove = invoices.filter((i) => i.status === "submitted");
  const toPay = invoices.filter((i) => i.status === "approved");
  const hidden = (id: string) => (
    <>
      <input type="hidden" name="invoice_id" value={id} />
      <input type="hidden" name="back" value={back} />
    </>
  );
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {bulk && <th aria-label="Select"></th>}
              <th>Date</th>
              {showSub && <th>Sub</th>}
              {showJob && <th>Job</th>}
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
              <tr key={i.id}>
                {bulk && (
                  <td>
                    {(i.status === "submitted" || i.status === "approved") && (
                      <input type="checkbox" name="invoice_ids" value={i.id} form={formId} defaultChecked aria-label="Select invoice" />
                    )}
                  </td>
                )}
                <td className="nowrap">{date(i.invoice_date)}</td>
                {showSub && <td>{i.subName}</td>}
                {showJob && <td>{i.jobName}</td>}
                <td>
                  {i.invoice_no ?? "—"}
                  <DocLinks docs={docs?.get(i.id)?.filter((d) => d.doc_kind !== "waiver")} />
                  {!docs?.get(i.id)?.filter((d) => d.doc_kind !== "waiver").length && docs && !i.is_retainage_release ? <div className="small muted">No PDF</div> : null}
                </td>
                <td>
                  {i.contractTitle}
                  {i.description ? <div className="small muted">{i.description}</div> : null}
                  {i.status === "rejected" && i.reject_reason ? <div className="small muted">Rejected: {i.reject_reason}</div> : null}
                </td>
                <td className="right">
                  {money(i.amount)}
                  {Number(i.retainage_held ?? 0) > 0 && <div className="small muted">{money(i.retainage_held)} held</div>}
                  {i.is_retainage_release && <div className="small muted">Retainage release</div>}
                </td>
                <td>
                  {(() => {
                    const files = docs?.get(i.id)?.filter((d) => d.doc_kind === "waiver") ?? [];
                    const has = files.length > 0 || (i.waiver_status && i.waiver_status !== "none");
                    return (
                      <>
                        <span className={`badge ${has ? "signed" : i.status === "rejected" ? "draft" : "punch_list"}`}>
                          {i.waiver_status && i.waiver_status !== "none" ? WAIVER_LABEL[i.waiver_status] : files.length ? "Waiver on file" : "No waiver"}
                        </span>
                        <DocLinks docs={files} />
                        {i.status !== "rejected" && (
                          <details className="no-print">
                            <summary className="small">{has ? "Change" : "Add"}</summary>
                            <form action={saveWaiver} className="stack" style={{ marginTop: 4, minWidth: 200 }}>
                              {hidden(i.id)}
                              <select name="waiver_status" defaultValue={i.waiver_status && i.waiver_status !== "none" ? i.waiver_status : "conditional"} aria-label="Waiver type">
                                <option value="conditional">Conditional (before payment)</option>
                                <option value="unconditional">Unconditional (after payment)</option>
                                <option value="none">None</option>
                              </select>
                              <input type="file" name="waiver_file" accept="application/pdf,image/jpeg,image/png" aria-label="Waiver file" />
                              <button className="btn small">Save waiver</button>
                            </form>
                          </details>
                        )}
                      </>
                    );
                  })()}
                </td>
                <td>
                  <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                  {i.status === "paid" && i.paid_date ? <div className="small muted">{date(i.paid_date)}{i.paid_ref ? ` · ${i.paid_ref}` : ""}</div> : null}
                </td>
                <td className="no-print">
                  <div className="row">
                    {i.status === "submitted" && (
                      <form action={approveInvoice}>
                        {hidden(i.id)}
                        <button className="btn small primary">Approve</button>
                      </form>
                    )}
                    {i.status === "approved" && (
                      <details>
                        <summary className="btn small">Mark paid</summary>
                        <form action={markInvoicePaid} className="stack" style={{ marginTop: 4, minWidth: 180 }}>
                          {hidden(i.id)}
                          <input name="paid_date" type="date" aria-label="Date paid" />
                          <input name="paid_ref" placeholder="Check # (optional)" aria-label="Check number" />
                          <button className="btn small primary">Paid</button>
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
            ))}
          </tbody>
        </table>
      </div>
      {bulk && (toApprove.length > 0 || toPay.length > 0) && (
        <form id={formId} className="row no-print" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="back" value={back} />
          {toApprove.length > 0 && (
            <button className="btn primary" formAction={approveInvoices}>
              Approve ticked invoices
            </button>
          )}
          {toPay.length > 0 && (
            <>
              <button className={`btn${toApprove.length ? "" : " primary"}`} formAction={payInvoices}>
                Mark ticked invoices paid
              </button>
              <input name="paid_date" type="date" aria-label="Date paid" />
              <input name="paid_ref" placeholder="Check # (optional)" aria-label="Check number" style={{ width: 150 }} />
            </>
          )}
          {toApprove.length > 0 && <span className="small muted">Approving adds each invoice to its job&apos;s costs.</span>}
        </form>
      )}
    </>
  );
}
