"use client";

import { useRef, useState, useTransition } from "react";
import { previewInvoiceWaiver, sendInvoice } from "@/app/sub/actions";
import { BillFields, type BillContract } from "./BillFields";
import { WaiverSignFields, WaiverWords } from "./WaiverSign";

export type InvoiceContract = BillContract & {
  /** Who the invoice has to be made out to: the property's owner and address. */
  owner: string | null;
  address: string | null;
  /** The office has filled in what the lien waiver needs. */
  waiverReady: boolean;
};

/**
 * Sub portal: send an invoice, extra work included, and sign its lien waiver in
 * the same step. Nothing is sent until the signature. If the office hasn't
 * filled in the property yet, or the waiver was signed on paper, it just sends.
 */
export function SendInvoiceForm({ contracts, back, min, signer }: { contracts: InvoiceContract[]; back: string; min: string; signer: { name: string; title: string } }) {
  const form = useRef<HTMLFormElement>(null);
  const [contractId, setContractId] = useState(contracts.length === 1 ? contracts[0].id : "");
  const [paper, setPaper] = useState(false);
  const [waiver, setWaiver] = useState<{ body: string; seen: string } | null>(null);
  const [problem, setProblem] = useState("");
  const [reading, startReading] = useTransition();
  const typed = useRef(0);
  const c = contracts.find((x) => x.id === contractId);
  const signHere = !paper && (!c || c.waiverReady);

  const changed = (e: React.FormEvent<HTMLFormElement>) => {
    // Filling in the signature doesn't change the invoice.
    if ((e.target as HTMLElement).closest(".sign-step")) return;
    const fd = new FormData(e.currentTarget);
    setContractId(String(fd.get("subcontract_id") ?? ""));
    setPaper(((fd.get("waiver") as File | null)?.size ?? 0) > 0);
    // The waiver is for the numbers it was made from. New numbers, new waiver.
    typed.current++;
    setWaiver(null);
    setProblem("");
  };
  const read = () => {
    if (!form.current?.reportValidity()) return;
    const fd = new FormData(form.current);
    for (const f of ["file", "extra_file", "waiver"]) fd.delete(f); // Only the numbers are needed here.
    const at = typed.current;
    startReading(async () => {
      try {
        const r = await previewInvoiceWaiver(fd);
        if (at !== typed.current) return;
        if ("error" in r) setProblem(r.error);
        else setWaiver(r);
      } catch {
        setProblem("That didn't go through. Check your connection and try again.");
      }
    });
  };

  return (
    <form
      ref={form}
      data-keep="send-invoice"
      className="stack"
      onChange={changed}
      onSubmit={(e) => {
        // Enter in a box reads the waiver first; it never sends an unsigned invoice.
        if (signHere && !waiver) {
          e.preventDefault();
          e.stopPropagation();
          read();
        }
      }}
      action={async (fd) => {
        if (signHere && waiver) fd.set("seen", waiver.seen);
        await sendInvoice(fd);
      }}
    >
      <input type="hidden" name="back" value={back} />
      <BillFields contracts={contracts} />
      {c && (c.owner || c.address) && (
        <p className="notice small" style={{ margin: 0 }}>
          Make your invoice out to <strong>{[c.owner, c.address].filter(Boolean).join(", ")}</strong>.
        </p>
      )}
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
      {problem && <p className="error" role="alert" style={{ margin: 0 }}>{problem}</p>}
      {!signHere ? (
        <>
          <div><button className="btn primary">Send invoice</button></div>
          {!paper && <p className="small muted" style={{ margin: 0 }}>The office is still filling in the property for this job. We&apos;ll email you when the lien waiver is ready to sign.</p>}
        </>
      ) : !waiver ? (
        <>
          <div><button type="button" className="btn primary" disabled={reading} onClick={read}>{reading ? "Filling it in…" : "Next: sign the lien waiver"}</button></div>
          <p className="small muted" style={{ margin: 0 }}>We fill the waiver in from your invoice. It only counts once you have the money.</p>
        </>
      ) : (
        <div className="stack sign-step">
          <h3 style={{ margin: 0 }}>Read and sign the lien waiver</h3>
          <p className="small muted" style={{ margin: 0 }}>It only counts once you have the money. After you&apos;re paid, you sign one more.</p>
          <WaiverWords body={waiver.body} />
          <WaiverSignFields kind="conditional" final={/FINAL PAYMENT/.test(waiver.body.split("\n")[0])} min={min} signer={signer} />
          <div><button className="btn primary">Sign and send invoice</button></div>
        </div>
      )}
    </form>
  );
}
