"use client";

import { useState } from "react";

/** "Do you still owe anyone?" on a waiver. A yes opens a short list of names and amounts. */
export function OwedFields({ min }: { min: string }) {
  const [owe, setOwe] = useState<"" | "yes" | "no">("");
  const [rows, setRows] = useState(1);
  return (
    <fieldset className="extra-q">
      <legend>Do you still owe any one supplier or sub {min} or more for this job?</legend>
      <div className="row">
        <label className="check"><input type="radio" name="owe" value="no" required checked={owe === "no"} onChange={() => setOwe("no")} /> No</label>
        <label className="check"><input type="radio" name="owe" value="yes" checked={owe === "yes"} onChange={() => setOwe("yes")} /> Yes</label>
      </div>
      {owe === "yes" && (
        <>
          {Array.from({ length: rows }, (_, n) => (
            <div className="form-grid" key={n}>
              <label>Who<input name="owe_name" required={n === 0} maxLength={80} placeholder="e.g. Valley Lumber" /></label>
              <label>How much<input name="owe_amount" required={n === 0} inputMode="decimal" placeholder="$" /></label>
            </div>
          ))}
          <div><button type="button" className="btn small" onClick={() => setRows(rows + 1)}>Add another</button></div>
          <p className="small muted" style={{ margin: 0 }}>We&apos;ll need a lien waiver from each of them before this invoice is paid. You can upload it here after you sign.</p>
        </>
      )}
    </fieldset>
  );
}
