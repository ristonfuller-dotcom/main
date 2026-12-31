"use client";

import { useState, useTransition } from "react";
import type { LotReport } from "@/lib/site";
import type { LotMatch } from "@/lib/site-lookup";
import { findLot, pickLot, type LotState } from "./actions";

/** Look the lot up on public maps by address or tax account number. The report goes to the form through onLot. */
export function LotLookup({ start, onLot }: { start: string; onLot: (lot: LotReport) => void }) {
  const [edited, setEdited] = useState<string | null>(null);
  const typed = edited ?? start;
  const [matches, setMatches] = useState<LotMatch[]>([]);
  const [error, setError] = useState("");
  const [pending, begin] = useTransition();

  const ask = (call: () => Promise<LotState>) =>
    begin(async () => {
      setError("");
      let r: LotState;
      try {
        r = await call();
      } catch {
        r = { error: "Couldn't reach Job Manager. Check your connection and try again." };
      }
      setMatches(r.matches ?? []);
      if (r.error) setError(r.error);
      if (r.lot) onLot(r.lot);
    });
  const look = () => {
    if (typed.trim() && !pending) ask(() => findLot(typed));
  };

  return (
    <section className="card stack" aria-labelledby="look-up-lot">
      <h2 id="look-up-lot" style={{ margin: 0 }}>
        Look up the lot
      </h2>
      <label>
        Address or borough tax account number
        <input
          value={typed}
          onChange={(e) => setEdited(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              look();
            }
          }}
          maxLength={120}
          placeholder="e.g. 1234 N Example Dr"
        />
        <span className="small muted">Mat-Su Borough lots only. Gets the lot size, slope, soil, wetlands, flood zone and who serves it.</span>
      </label>
      <div>
        <button type="button" className="btn primary" disabled={pending || !typed.trim()} onClick={look}>
          {pending ? "Checking the maps…" : "Look up the lot"}
        </button>
      </div>
      {error ? (
        <p className="error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      ) : null}
      {matches.length ? (
        <div className="stack" style={{ gap: "0.4rem" }}>
          <div className="small">Which one?</div>
          {matches.map((m) => (
            <button key={m.account} type="button" className="btn small" style={{ justifyContent: "flex-start", whiteSpace: "normal", textAlign: "left" }} disabled={pending} onClick={() => ask(() => pickLot(m.account, m.label))}>
              {m.label}
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
