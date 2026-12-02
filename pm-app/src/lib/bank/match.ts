// Matching bank lines to records in the app. Pure functions.

export type MatchKind = "sub_invoice" | "draw" | "client_payment" | "cost_entry" | "book_entry";
export type BookItem = {
  kind: MatchKind;
  id: string;
  date: string;
  /** Signed like the bank: money in positive, money out negative. */
  amount: number;
  /** Book entries from a Yardi export may not say which way the money went. */
  eitherWay?: boolean;
  checkNo: string | null;
  label: string;
  /** Words to look for in the bank description (payee name). */
  name: string | null;
};
export type BankLine = { id: string; date: string; amount: number; description: string; checkNo: string | null; matchId: string | null; label: string | null };
export type Candidate = { item: BookItem; score: number; days: number };

const cents = (n: number) => Math.round(n * 100);
const dayDiff = (bank: string, book: string) => Math.round((Date.parse(bank) - Date.parse(book)) / 86400000);
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
const STOP = new Set(["llc", "inc", "the", "and", "company", "services", "construction", "pos", "ach", "debit", "credit", "purchase", "payment", "check"]);

/** Same amount, plausible date, bonus for check number and payee name. */
export function candidatesFor(line: BankLine, items: BookItem[]): Candidate[] {
  const out: Candidate[] = [];
  for (const item of items) {
    const sameAmount = item.eitherWay ? Math.abs(cents(item.amount)) === Math.abs(cents(line.amount)) : cents(item.amount) === cents(line.amount);
    if (!sameAmount) continue;
    const days = dayDiff(line.date, item.date);
    const checkHit = !!line.checkNo && !!item.checkNo && line.checkNo.replace(/^0+/, "") === item.checkNo.replace(/^0+/, "");
    // Money out: checks can clear weeks later. Money in: deposits land within days.
    const window = line.amount < 0 ? days >= -5 && days <= 60 : days >= -5 && days <= 15;
    if (!window && !checkHit) continue;
    let score = 50 - Math.min(Math.abs(days), 45);
    if (checkHit) score += 100;
    else if (line.checkNo && item.checkNo) score -= 60; // both have check numbers and they differ
    const desc = new Set(words(line.description));
    if (item.name && words(item.name).some((w) => desc.has(w))) score += 25;
    out.push({ item, score, days });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Matches sure enough to make without asking: a check number hit, or the only
 * candidate for a line that is also the only line wanting that record.
 */
export function autoMatch(lines: BankLine[], items: BookItem[]): { lineId: string; item: BookItem }[] {
  const open = lines.filter((l) => !l.matchId && !l.label);
  const byLine = new Map(open.map((l) => [l.id, candidatesFor(l, items).filter((c) => c.score > 0)]));
  const wanted = new Map<string, number>();
  for (const cs of byLine.values()) for (const c of cs) wanted.set(c.item.kind + c.item.id, (wanted.get(c.item.kind + c.item.id) ?? 0) + 1);
  const used = new Set<string>();
  const out: { lineId: string; item: BookItem }[] = [];
  // Check-number hits first, then unique pairs.
  const ordered = [...byLine.entries()].sort((a, b) => (b[1][0]?.score ?? 0) - (a[1][0]?.score ?? 0));
  for (const [lineId, cs] of ordered) {
    const top = cs.find((c) => !used.has(c.item.kind + c.item.id));
    if (!top) continue;
    const key = top.item.kind + top.item.id;
    const sure = top.score >= 100 || (cs.length === 1 && wanted.get(key) === 1);
    if (!sure) continue;
    used.add(key);
    out.push({ lineId, item: top.item });
  }
  return out;
}

/** Bank fees, interest, transfers: labels from the description alone. */
export function autoLabel(description: string, amount: number): string | null {
  const d = description.toLowerCase();
  if (/service charge|maintenance fee|monthly fee|analysis fee|wire fee|\bnsf\b|overdraft fee|stop payment fee|\bfee\b/.test(d)) return "Bank fee";
  if (/interest (paid|earned|credit)|^interest$|int earned/.test(d) && amount > 0) return "Interest earned";
  if (/transfer|xfer|tfr\b/.test(d)) return "Transfer between accounts";
  if (/loan (payment|pmt)|ln pmt|loan pymt/.test(d) && amount < 0) return "Loan payment";
  return null;
}

export const LABELS = [
  "Bank fee",
  "Interest earned",
  "Transfer between accounts",
  "Loan payment",
  "Loan advance",
  "Owner contribution",
  "Owner draw",
  "Payroll",
  "Rent deposit",
  "Credit card payment",
  "Taxes",
  "Paid outside the app (QuickBooks bill)",
  "Other",
];
