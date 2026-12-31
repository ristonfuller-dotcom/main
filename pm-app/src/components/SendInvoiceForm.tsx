import { sendInvoice } from "@/app/sub/actions";
import { BillFields, type BillContract } from "./BillFields";

/** Sub portal: send an invoice, extra work included. */
export function SendInvoiceForm({ contracts, back }: { contracts: BillContract[]; back: string }) {
  return (
    <form action={sendInvoice} className="stack">
      <input type="hidden" name="back" value={back} />
      <BillFields contracts={contracts} />
      <div className="form-grid">
        <label className="wide">Your invoice (PDF or photo)<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required /></label>
      </div>
      <label className="check"><input type="checkbox" name="is_final" /> This is my last invoice on this contract. My work is finished.</label>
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
  );
}
