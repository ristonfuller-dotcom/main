import { approveInvoice, markInvoicePaid, rejectInvoice } from "@/app/(staff)/subs/actions";
import { date, money } from "@/lib/format";
import { INVOICE_BADGE, INVOICE_STATUS_LABEL, type SubInvoice } from "@/lib/subs";

type Row = SubInvoice & { subName?: string; jobName?: string; contractTitle?: string };

/** Sub invoices with approve / reject / paid buttons for staff. */
export function SubInvoiceTable({ invoices, back, showSub, showJob }: { invoices: Row[]; back: string; showSub?: boolean; showJob?: boolean }) {
  if (!invoices.length) return <p className="muted">No invoices yet.</p>;
  const hidden = (id: string) => (
    <>
      <input type="hidden" name="invoice_id" value={id} />
      <input type="hidden" name="back" value={back} />
    </>
  );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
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
              <td className="nowrap">{date(i.invoice_date)}</td>
              {showSub && <td>{i.subName}</td>}
              {showJob && <td>{i.jobName}</td>}
              <td>{i.invoice_no ?? "—"}</td>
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
                      <button className="btn small primary">Mark paid</button>
                    </form>
                  )}
                  {(i.status === "submitted" || i.status === "approved") && (
                    <form action={rejectInvoice} className="row">
                      {hidden(i.id)}
                      <input name="reason" placeholder="Reason" aria-label="Reason for rejecting" style={{ width: 110 }} />
                      <button className="btn small danger">Reject</button>
                    </form>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
