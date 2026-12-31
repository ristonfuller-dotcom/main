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

/** Bills whose trade isn't known go here, and the other job accounts copy its type. */
export const CATCH_ALL = "Construction in progress";
/** Already in QuickBooks: where bills go on a job built for a client, whose costs are expenses, not our building. */
export const CLIENT_JOB_ACCOUNT = "Subcontractors";

/** Job costs that aren't a sub's trade, and the Job Manager category each one files under. */
const OTHER_ACCOUNTS: [account: string, category: string][] = [
  ["Land", "Land & Closing"],
  ["Lumber and materials", "Lumber & Building Materials"],
  ["Trusses", "Trusses"],
  ["Doors and hardware", "Doors & Hardware"],
  ["Appliances", "Appliances"],
  ["Permits and engineering", "Permits, Engineering & Inspections"],
  ["Project management", "Project Management"],
  ["Construction interest", "Loan Interest"],
  ["Loan fees", "Loan Closing & Fees"],
  ["Builders risk insurance", "Insurance"],
  ["Property tax", "Taxes & Fees"],
  ["Temp heat and fuel", "Temp Heat & Fuel"],
  ["Temporary power and utilities", "Utilities (Build)"],
  ["Dumpsters and cleanup", "Dumpsters & Cleanup"],
  ["Snow removal", "Snow Removal"],
  ["HOA dues", "HOA Dues"],
];

/** Every job cost account: what "Set up job accounts" makes sure QuickBooks has. */
export const JOB_ACCOUNTS = [...TRADE_ACCOUNTS, ...OTHER_ACCOUNTS.map(([name]) => name)];

/** The Job Manager category for a QuickBooks account name. Names we don't know stay as they are. */
export function categoryFor(account: string): string {
  const k = account.trim().toLowerCase();
  return OTHER_ACCOUNTS.find(([name]) => name.toLowerCase() === k)?.[1] ?? account.trim();
}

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
