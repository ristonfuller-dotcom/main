import { approveInvoice, approveInvoices, markInvoicePaid, payInvoices, rejectInvoice } from "@/app/(staff)/subs/actions";
import { date, money } from "@/lib/format";
import type { DocLink } from "@/lib/files";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL, type SubInvoice } from "@/lib/subs";

type Row = SubInvoice & { subName?: string; jobName?: string; contractTitle?: string };

export function DocLinks({ docs }: { docs?: DocLink[] }) {
  if (!docs?.length) return null;
  return (
    <div className="small">
      {docs.map((d) => (
        <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>
          📄 {d.file_name}
        </a>
      ))}
    </div>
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
}: {
  invoices: Row[];
  back: string;
  docs?: Map<string, DocLink[]>;
  showSub?: boolean;
  showJob?: boolean;
  bulk?: boolean;
}) {
  if (!invoices.length) return <p className="muted">No invoices here.</p>;
  const formId = `bulk-${back.replace(/\W/g, "")}`;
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
                  <DocLinks docs={docs?.get(i.id)} />
                  {!docs?.get(i.id)?.length && docs ? <div className="small muted">No PDF</div> : null}
                </td>
                <td>
                  {i.contractTitle}
                  {i.description ? <div className="small muted">{i.description}</div> : null}
                  {i.status === "rejected" && i.reject_reason ? <div className="small muted">Rejected: {i.reject_reason}</div> : null}
                </td>
                <td className="right">{money(i.amount)}</td>
                <td>
                  <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                  {i.status === "paid" && i.paid_date ? <div className="small muted">{date(i.paid_date)}</div> : null}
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
                      <form action={markInvoicePaid}>
                        {hidden(i.id)}
                        <button className="btn small">Mark paid</button>
                      </form>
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
              <button className="btn" formAction={payInvoices}>
                Mark ticked approved invoices paid
              </button>
              <input name="paid_date" type="date" aria-label="Date paid" />
            </>
          )}
          <span className="small muted">Approving adds each invoice to its job&apos;s costs.</span>
        </form>
      )}
    </>
  );
}
