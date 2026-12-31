// One sub bill for several trades ("framing and siding, one price"), split so each
// trade's cost and QuickBooks account get their part.
import { BILL_GROUPS, categoryFor } from "./qbo-trades";
import { round2 as cents } from "./estimate-math";

/** One part of a bill. account null = the contract's own trade (on a retainage release for older, unsplit bills). */
export type SplitPart = { account: string | null; category: string | null; amount: number; held?: number; cost_entry_id?: string | null };

/** Where a new bill's split came from (its PDF, or the contract's prices) and what to check before approving it. */
export type SplitNote = { from: "pdf" | "prices" | null; check: string[] };

const CHOICES = new Set(BILL_GROUPS.flatMap((g) => g.accounts.map((a) => a.name)));

/** A trade on a contract with a price for each: what's on the contract and what's still to bill. */
export type TradeLeft = { account: string; left: number; price: number };

type BilledPart = { status: string; is_retainage_release?: boolean; extra_amount?: number | null; extra_account?: string | null; split?: SplitPart[] | null };

/** What's left to bill for each trade on one contract. Extra work counts once it's approved, like on the contract itself. */
export function tradesLeft(prices: SplitPart[] | null | undefined, invoices: BilledPart[]): TradeLeft[] | undefined {
  if (!prices?.length) return undefined;
  const billed = (account: string) =>
    invoices
      .filter((i) => i.status !== "rejected" && !i.is_retainage_release)
      .reduce((t, i) => {
        const part = i.split?.find((p) => p.account === account);
        const pending = i.status === "submitted" && i.extra_account === account ? Number(i.extra_amount ?? 0) : 0;
        return t + (part ? Number(part.amount) - pending : 0);
      }, 0);
  return prices.map((p) => ({ account: p.account!, price: Number(p.amount), left: cents(Number(p.amount) - billed(p.account!)) }));
}

/** One total shared across the trades by what's left on each (or by price once nothing is), to the cent. */
export function shareOut(total: number, trades: TradeLeft[]): number[] {
  const left = trades.map((t) => Math.max(t.left, 0));
  const weight = left.some((w) => w > 0) ? left : trades.map((t) => t.price);
  const sum = weight.reduce((a, b) => a + b, 0);
  let before = 0;
  return weight.map((w) => {
    const from = cents((total * before) / sum);
    before += w;
    return cents(cents((total * before) / sum) - from);
  });
}

/**
 * The form's rows as parts of the bill, or what's wrong with them. One amount
 * left blank gets whatever is left. No rows = no split.
 */
export function readSplit(total: number, rows: { account: string; amount: string }[], what = "bill"): { parts: SplitPart[] } | { error: string } {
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
    return { error: left < 0 || rest ? `The parts add up to more than the ${what}, $${total.toFixed(2)}.` : `$${left.toFixed(2)} of the ${what} isn't split yet. Leave one amount blank to give it the rest.` };
  }
  return { parts };
}

/** The rows of components/TradeRows, as typed. */
export function splitRows(fd: FormData): { account: string; amount: string }[] {
  const amounts = fd.getAll("split_amount").map(String);
  return fd.getAll("split_account").map((a, n) => ({ account: String(a), amount: amounts[n] ?? "" }));
}
