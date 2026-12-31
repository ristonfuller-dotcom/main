"use client";

import { useState } from "react";
import { money } from "@/lib/format";

export type BillContract = { id: string; label: string; left: number };

const toNumber = (s: string) => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() && Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/**
 * The part of an invoice form that knows the contract: which one, how much, and
 * how much of it is extra work. Says so on the spot when the bill is over what's
 * left, instead of after it's sent. The database checks it all again.
 */
export function BillFields({ contracts, staff }: { contracts: BillContract[]; staff?: boolean }) {
  const only = contracts.length === 1 ? contracts[0] : null;
  const [id, setId] = useState(only?.id ?? "");
  const [amount, setAmount] = useState("");
  const [extra, setExtra] = useState<"" | "yes" | "no">("");
  const [extraAmount, setExtraAmount] = useState("");
  const c = contracts.find((x) => x.id === id);
  const total = toNumber(amount);
  const extraNum = extra === "yes" ? toNumber(extraAmount) : 0;
  const over = c ? Math.round((total - Math.max(c.left, 0)) * 100) / 100 : 0;
  // What still doesn't fit the contract after the extra work is set aside.
  const short = Math.round((over - extraNum) * 100) / 100;
  const problem =
    total > 0 && extra === "yes" && extraNum > total ? "The extra work can't be more than the whole invoice."
    : total > 0 && c && short > 0
      ? extra === "yes"
        ? `${money(total - extraNum)} is more than the ${money(Math.max(c.left, 0))} left on the contract. The extra work would need to be at least ${money(over)}.`
        : `That's ${money(over)} more than the ${money(Math.max(c.left, 0))} left on the contract. If the ${money(over)} is extra work, pick Yes. If not, lower the amount.`
      : "";
  const pickYes = () => {
    setExtra("yes");
    if (!extraAmount && over > 0) setExtraAmount(over.toFixed(2));
  };
  return (
    <>
      <div className="form-grid">
        {only ? (
          <div className="wide small">
            <input type="hidden" name="subcontract_id" value={only.id} />
            <strong>{only.label}</strong> ({money(only.left)} left to bill)
          </div>
        ) : (
          <label className="wide">
            {staff ? "Sub, job and contract" : "Job and contract"}
            <select name="subcontract_id" required value={id} onChange={(e) => setId(e.target.value)}>
              <option value="" disabled>Pick one…</option>
              {contracts.map((x) => (
                <option key={x.id} value={x.id}>{x.label} ({money(x.left)} left)</option>
              ))}
            </select>
          </label>
        )}
        <label>{staff ? "Invoice #" : "Your invoice #"}<input name="invoice_no" required={!staff} autoComplete="off" /></label>
        <label>
          {staff ? "Invoice total" : "Your invoice total"}
          <input name="amount" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="$" autoComplete="off" />
        </label>
      </div>
      <fieldset className="extra-q">
        <legend>Is any of this extra work, not in {staff ? "the" : "your"} contract?</legend>
        <div className="row">
          <label className="check"><input type="radio" name="extra" value="no" required checked={extra === "no"} onChange={() => setExtra("no")} /> No</label>
          <label className="check"><input type="radio" name="extra" value="yes" checked={extra === "yes"} onChange={pickYes} /> Yes, some of it is extra</label>
        </div>
        {extra === "yes" && (
          <div className="form-grid">
            <label>How much is extra<input name="extra_amount" inputMode="decimal" required value={extraAmount} onChange={(e) => setExtraAmount(e.target.value)} placeholder="$" autoComplete="off" /></label>
            <label className="wide">What was the extra work<input name="extra_reason" required maxLength={300} placeholder="e.g. Hit rock digging the north wall, 6 hours of hammer" /></label>
            <label className="wide">Photo or PDF of the extra (optional)<input name="extra_file" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
          </div>
        )}
        {problem ? (
          <p className="error small" role="alert" style={{ margin: 0 }}>{problem}</p>
        ) : extraNum > 0 && total > 0 ? (
          <p className="small" style={{ margin: 0 }}>
            <strong>{money(total - extraNum)}</strong> on {staff ? "the" : "your"} contract + <strong>{money(extraNum)}</strong> extra = <strong>{money(total)}</strong>
          </p>
        ) : null}
        {/* Blocks sending while the numbers don't add up, so nothing typed is lost. */}
        <input tabIndex={-1} aria-hidden="true" className="sr-check" value={problem ? "" : "ok"} onChange={() => {}} required
          ref={(el) => el?.setCustomValidity(problem)} />
      </fieldset>
    </>
  );
}
