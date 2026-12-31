/**
 * One QuickBooks account per trade, so its general ledger and reports show
 * Plumbing, Paving and so on instead of one "Subcontractors" lump. The job is
 * a separate tag on the same line (the QuickBooks customer).
 *
 * These are plain accounts, not subaccounts: Intuit's help says a parent
 * account holds only five.
 */
const ACCOUNTS: [account: string, words: RegExp][] = [
  ["Site work", /site ?work|excavat|earthwork|grading|clearing/],
  ["Well and septic", /\bwells?\b|septic/],
  // Not "Utilities": QuickBooks usually has that one already, for power and gas bills.
  ["Site utilities", /utilit|\bsewer|water main/],
  ["Concrete", /concrete|foundation|flatwork|footing/],
  ["Framing", /framing|framer/],
  ["Roofing", /roof/],
  ["Windows", /window/],
  ["Siding", /siding/],
  ["Plumbing", /plumb/],
  ["Mechanical", /mechanical|hvac|heating|ventilation/],
  ["Electrical", /electric/],
  ["Fire sprinklers", /sprinkler/],
  ["Insulation", /insulat/],
  ["Drywall", /drywall|sheetrock/],
  ["Painting", /paint/],
  ["Flooring", /flooring|carpet|\btile/],
  ["Cabinets", /cabinet|countertop/],
  ["Finish carpentry", /finish carpentry|interior door|millwork|\btrim\b/],
  ["Gutters", /gutter/],
  ["Paving", /paving|asphalt|driveway/],
  ["Landscaping", /landscap/],
  ["Final cleaning", /cleaning/],
];

export const TRADE_ACCOUNTS = ACCOUNTS.map(([name]) => name);

/** The account for one piece of text: the trade it names first ("Plumbing & Heating" is Plumbing). */
function accountIn(text: string | null | undefined): string | null {
  const t = (text ?? "").toLowerCase();
  let best: { at: number; name: string } | null = null;
  for (const [name, words] of ACCOUNTS) {
    const at = t.search(words);
    if (at >= 0 && (!best || at < best.at)) best = { at, name };
  }
  return best?.name ?? null;
}

/** Pass the most exact source first: the bid package's trade, the contract's title, then the sub's usual trade. */
export function tradeAccount(...sources: (string | null | undefined)[]): string | null {
  for (const s of sources) {
    const found = accountIn(s);
    if (found) return found;
  }
  return null;
}
