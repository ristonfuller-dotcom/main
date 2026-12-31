"use client";

import { Fragment, useState } from "react";

export type ChecklistItem = { id: string; label: string; is_alternate: boolean };
type Answer = { answer: string; amount: number | null };

/**
 * The scope checklist on a bid. Tap anywhere in a box to pick it. The browser
 * points at a missed item before anything is sent, so nothing typed is lost.
 */
export function BidChecklist({ items, answers }: { items: ChecklistItem[]; answers: Record<string, Answer> }) {
  const [pick, setPick] = useState<Record<string, string>>(() => Object.fromEntries(items.map((i) => [i.id, answers[i.id]?.answer ?? ""])));
  const set = (id: string, v: string) => setPick((p) => ({ ...p, [id]: v }));
  const base = items.filter((i) => !i.is_alternate);
  const radio = (it: ChecklistItem, value: string, what: string, disabled = false) => (
    <label className="tap">
      <input type="radio" name={`ans_${it.id}`} value={value} required disabled={disabled} checked={pick[it.id] === value} onChange={() => set(it.id, value)} aria-label={`${it.label}: ${what}`} />
    </label>
  );
  return (
    <div className="stack">
      <div>
        <strong>Checklist</strong>
        <div className="small muted">For each item, tell us if it&apos;s in your price, not included, or priced separately. Every bid answers the same list.</div>
      </div>
      {base.length > 1 && (
        <div>
          <button type="button" className="btn" onClick={() => setPick((p) => ({ ...p, ...Object.fromEntries(base.map((i) => [i.id, "in"])) }))}>
            It&apos;s all in my price
          </button>
          <span className="small muted"> Then change any that aren&apos;t.</span>
        </div>
      )}
      <div className="table-wrap">
        <table className="bid-check">
          <thead><tr><th>Item</th><th>In my price</th><th>Not included</th><th>Separate price</th></tr></thead>
          <tbody>
            {items.map((it, n) => (
              <Fragment key={it.id}>
                {it.is_alternate && (n === 0 || !items[n - 1].is_alternate) && (
                  <tr><td colSpan={4} className="small muted"><strong>Alternates:</strong> optional add-ons. Price them if you can, or mark not included.</td></tr>
                )}
                <tr>
                  <td>{it.label}</td>
                  <td>{radio(it, "in", "in my price", it.is_alternate)}</td>
                  <td>{radio(it, "out", "not included")}</td>
                  <td className="row" style={{ flexWrap: "nowrap" }}>
                    {radio(it, "price", "separate price")}
                    <input
                      name={`amt_${it.id}`}
                      inputMode="decimal"
                      placeholder="$"
                      defaultValue={answers[it.id]?.amount ?? ""}
                      required={pick[it.id] === "price"}
                      onChange={(e) => e.target.value.trim() && pick[it.id] !== "price" && set(it.id, "price")}
                      style={{ width: 100 }}
                      aria-label={`${it.label}: price`}
                    />
                  </td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
