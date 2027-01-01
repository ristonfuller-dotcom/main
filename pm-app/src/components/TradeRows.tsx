import type { SplitPart } from "@/lib/bill-split";
import { BILL_GROUPS } from "@/lib/qbo-trades";

/** Rows of "trade, amount", for splitting a bill or pricing a contract by trade. */
export function TradeRows({ parts, suggest = [] }: { parts?: SplitPart[] | null; suggest?: string[] }) {
  const filled = parts?.length ? parts.map((p) => ({ account: p.account ?? "", amount: Number(p.amount).toFixed(2) })) : suggest.map((account) => ({ account, amount: "" }));
  return (
    <>
      {Array.from({ length: Math.max(3, filled.length + 2) }, (_, n) => (
        <div key={n} className="row" style={{ flexWrap: "nowrap" }}>
          <select name="split_account" defaultValue={filled[n]?.account ?? ""} aria-label={`Trade ${n + 1}`}>
            <option value="">Pick a trade</option>
            {BILL_GROUPS.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.accounts.map((a) => <option key={a.name}>{a.name}</option>)}
              </optgroup>
            ))}
          </select>
          <input name="split_amount" inputMode="decimal" defaultValue={filled[n]?.amount ?? ""} placeholder="Amount" aria-label={`Amount ${n + 1}`} style={{ width: 110 }} />
        </div>
      ))}
    </>
  );
}
