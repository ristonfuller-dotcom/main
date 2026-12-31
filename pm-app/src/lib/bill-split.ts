// One sub bill for several trades ("framing and siding, one price"), split so each
// trade's cost and QuickBooks account get their part.
import { BILL_GROUPS, categoryFor } from "./qbo-trades";

/** One part of a bill. account null = the contract's own trade (on a retainage release for older, unsplit bills). */
export type SplitPart = { account: string | null; category: string | null; amount: number; held?: number; cost_entry_id?: string | null };

const cents = (n: number) => Math.round(n * 100) / 100;
const CHOICES = new Set(BILL_GROUPS.flatMap((g) => g.accounts.map((a) => a.name)));

/**
 * The form's rows as parts of the bill, or what's wrong with them. One amount
 * left blank gets whatever is left. No rows = no split.
 */
export function readSplit(total: number, rows: { account: string; amount: string }[]): { parts: SplitPart[] } | { error: string } {
  const used = rows.filter((r) => r.account || r.amount.trim());
  const parts: SplitPart[] = [];
  let rest: SplitPart | null = null;
  for (const r of used) {
    if (!CHOICES.has(r.account)) return { error: "Pick a trade for every amount." };
    if (parts.some((p) => p.account === r.account)) return { error: `${r.account} is on there twice. Put it on one line.` };
    const part: SplitPart = { account: r.account, category: categoryFor(r.account), amount: 0 };
    const typed = r.amount.replace(/[$,\s]/g, "");
    if (!typed) {
      if (rest) return { error: "Only one amount can be blank. It gets what's left." };
      rest = part;
    } else if (!/^\d*\.?\d{0,2}$/.test(typed) || !(Number(typed) > 0)) return { error: `"${r.amount}" isn't an amount. Type it like 1250.00.` };
    else part.amount = Number(typed);
    parts.push(part);
  }
  if (!parts.length) return { parts };
  const left = cents(total - parts.reduce((s, p) => s + p.amount, 0));
  if (rest && left > 0) rest.amount = left;
  else if (rest || left !== 0) {
    return { error: left < 0 || rest ? `The parts add up to more than the bill, $${total.toFixed(2)}.` : `$${left.toFixed(2)} of the bill isn't split yet. Leave one amount blank to give it the rest.` };
  }
  return { parts };
}
