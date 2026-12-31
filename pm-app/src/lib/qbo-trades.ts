/**
 * One QuickBooks account per trade, so its general ledger and reports show
 * Plumbing, Paving and so on instead of one "Subcontractors" lump. The job is
 * a separate tag on the same line (the QuickBooks customer).
 *
 * These are plain accounts, not subaccounts: Intuit's help says a parent
 * account holds only five.
 *
 * `words` find a sub's trade in a bid package or contract title. `category` is
 * the Job Manager category its costs file under, when that isn't the account's name.
 */
type JobAccount = { name: string; words?: RegExp; category?: string };

export const ACCOUNT_GROUPS: { group: string; accounts: JobAccount[] }[] = [
  {
    group: "Trade Contractors",
    accounts: [
      { name: "Site work", words: /site ?work|excavat|earthwork|grading|clearing/ },
      { name: "Well and water", words: /\bwells?\b|water (well|system)/ },
      { name: "Septic and sewer", words: /septic|\bsewer|drain ?field|leach/ },
      // Not "Utilities": QuickBooks usually has that one already, for power and gas bills.
      { name: "Utility connections", words: /utilit|water main|water(,| and| &) sewer/ },
      { name: "Concrete and foundation", words: /concrete|foundation|flatwork|footing|\bslab|damp ?proof|hold-?downs?\b/ },
      { name: "Framing", words: /framing|framer/ },
      { name: "Roofing", words: /roof/ },
      { name: "Siding", words: /siding/ },
      // "Metal roofing" and "steel studs" are the other trade.
      { name: "Steel and metals", words: /\bsteel\b(?! (stud|fram|roof|siding|door))|\bmetals\b|metal fab|awning/ },
      { name: "Overhead doors", words: /(overhead|garage) door/ },
      { name: "Plumbing", words: /plumb/ },
      { name: "Mechanical", words: /mechanical|hvac|heating|ventilation/ },
      { name: "Electrical", words: /electric/ },
      { name: "Insulation", words: /insulat/ },
      { name: "Drywall", words: /drywall|sheetrock/ },
      { name: "Painting", words: /paint/ },
      { name: "Flooring", words: /flooring|carpet|\btile/ },
      { name: "Cabinets and countertops", words: /cabinet|countertop/, category: "Cabinets & Countertops" },
      { name: "Finish carpentry", words: /finish carpentry|interior door|millwork|\btrim\b/ },
      { name: "Gutters", words: /gutter/ },
      { name: "Paving", words: /paving|asphalt|driveway/ },
      { name: "Landscaping", words: /landscap/ },
      { name: "Final cleaning", words: /cleaning/ },
    ],
  },
  {
    group: "Materials and Equipment",
    accounts: [
      { name: "Lumber and materials", category: "Lumber & Building Materials" },
      { name: "Trusses" },
      // Bought as a material, but it can still go out to bid.
      { name: "Windows", words: /window/ },
      { name: "Doors and hardware", category: "Doors & Hardware" },
      { name: "Appliances" },
      { name: "Supplies and small tools", category: "Supplies, Tools & Small Materials" },
    ],
  },
  {
    group: "Indirect and Soft Costs",
    accounts: [
      { name: "Architecture and plans" },
      { name: "Engineering and survey" },
      { name: "Permits and inspections" },
      { name: "Development legal" },
      { name: "Project management", category: "Project Management" },
    ],
  },
  {
    group: "General Conditions",
    accounts: [
      { name: "Site labor", category: "In-House Labor" },
      { name: "Equipment and site rentals" },
      { name: "Temp heat and fuel", category: "Temp Heat & Fuel" },
      { name: "Temporary power and utilities", category: "Utilities (Build)" },
      { name: "Dumpsters, cleanup and snow", category: "Dumpsters & Cleanup" },
    ],
  },
  {
    group: "Financing Costs",
    accounts: [
      { name: "Construction interest", category: "Loan Interest" },
      { name: "Loan fees and appraisals", category: "Loan Closing & Fees" },
      { name: "Construction insurance", category: "Insurance" },
      { name: "Property tax during construction", category: "Taxes & Fees" },
    ],
  },
  { group: "Real Estate Assets", accounts: [{ name: "Land", category: "Land & Closing" }] },
];

/** What a sub can bill for: the choices when a bill is split by trade. */
export const BILL_GROUPS = ACCOUNT_GROUPS.filter((g) => g.group !== "Financing Costs" && g.group !== "Real Estate Assets");

/** Bills whose trade isn't known go here, and the other job accounts copy its type. */
export const CATCH_ALL = "Construction in progress";
/** Already in QuickBooks: where bills go on a job built for a client, whose costs are expenses, not our building. */
export const CLIENT_JOB_ACCOUNT = "Subcontractors";

const ALL = ACCOUNT_GROUPS.flatMap((g) => g.accounts);
/** Every job cost account: what "Set up job accounts" makes sure QuickBooks has. */
export const JOB_ACCOUNTS = ALL.map((a) => a.name);

/** Names used before the list was redone, and what each is called now. "Set up job accounts" renames them. */
export const RENAMED: Record<string, string> = {
  "Well and septic": "Well and water",
  "Site utilities": "Utility connections",
  Concrete: "Concrete and foundation",
  Cabinets: "Cabinets and countertops",
  "Permits and engineering": "Permits and inspections",
  "Dumpsters and cleanup": "Dumpsters, cleanup and snow",
  "Loan fees": "Loan fees and appraisals",
  "Builders risk insurance": "Construction insurance",
  "Property tax": "Property tax during construction",
};
/** No longer used. A cost still on one files here. */
const RETIRED: Record<string, string> = { "Snow removal": "Snow Removal", "HOA dues": "HOA Dues" };

const lookup = (map: Record<string, string>, name: string) =>
  Object.entries(map).find(([k]) => k.toLowerCase() === name.trim().toLowerCase())?.[1];

/** Today's name for a QuickBooks account, so one that hasn't been renamed yet still works. */
export const currentName = (account: string): string => lookup(RENAMED, account) ?? account.trim();

/** The Job Manager category for a QuickBooks account name. Names we don't know stay as they are. */
export function categoryFor(account: string): string {
  const name = currentName(account);
  const known = ALL.find((a) => a.name.toLowerCase() === name.toLowerCase());
  return known ? (known.category ?? known.name) : (lookup(RETIRED, name) ?? name);
}

/** Every trade a title names, in order: "Framing, siding and roofing". */
export function tradesNamed(text: string): string[] {
  const t = text.toLowerCase();
  return ALL.flatMap(({ name, words }) => {
    const at = words ? t.search(words) : -1;
    return at >= 0 ? [{ at, name }] : [];
  })
    .sort((a, b) => a.at - b.at)
    .map((x) => x.name);
}

/** The account for one piece of text: the trade it names first ("Plumbing & Heating" is Plumbing). */
const accountIn = (text: string | null | undefined): string | null => tradesNamed(text ?? "")[0] ?? null;

/** Pass the most exact source first: the bid package's trade, the contract's title, then the sub's usual trade. */
export function tradeAccount(...sources: (string | null | undefined)[]): string | null {
  for (const s of sources) {
    const found = accountIn(s);
    if (found) return found;
  }
  return null;
}
