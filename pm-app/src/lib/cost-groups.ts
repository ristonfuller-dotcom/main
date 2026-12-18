/**
 * Every cost category rolls up into one cost type, so a job's history can be
 * read as: what the building itself cost, the land, the loan, and the bills
 * for keeping the site running. Unknown categories count as construction.
 */
export const COST_GROUPS = [
  "Construction",
  "Site running costs",
  "Loan and financing",
  "Insurance and taxes",
  "Land",
  "After move-in",
] as const;
export type CostGroup = (typeof COST_GROUPS)[number];

export const GROUP_HELP: Record<CostGroup, string> = {
  Construction: "Subs, materials, permits, engineering: the building itself",
  "Site running costs": "Temp heat, power, utilities, dumpsters, snow and office costs while building",
  "Loan and financing": "Loan interest, closing costs, lender fees, inspections, appraisals",
  "Insurance and taxes": "Builders risk, liability, property tax, licenses",
  Land: "Land purchase and its closing costs",
  "After move-in": "Costs after tenants moved in (operations, not build)",
};

const byCategory: Record<string, CostGroup> = {
  "land & closing": "Land",
  land: "Land",
  "interest & financing": "Loan and financing",
  "loan interest": "Loan and financing",
  "loan closing & fees": "Loan and financing",
  "appraisal & loan costs": "Loan and financing",
  insurance: "Insurance and taxes",
  "taxes & fees": "Insurance and taxes",
  "temp heat & fuel": "Site running costs",
  "temporary facilities": "Site running costs",
  "dumpsters & cleanup": "Site running costs",
  "utilities (build)": "Site running costs",
  "snow removal": "Site running costs",
  "hoa dues": "Site running costs",
  "admin & office": "Site running costs",
  advertising: "Site running costs",
  "screening fees": "Site running costs",
  "bank fees": "Site running costs",
  "software & misc": "Site running costs",
  "after move-in": "After move-in",
};

export function costGroup(category: string | null | undefined): CostGroup {
  const k = (category ?? "").trim().toLowerCase();
  if (byCategory[k]) return byCategory[k];
  if (k.startsWith("after move-in")) return "After move-in";
  return "Construction";
}

/** Categories offered when adding a cost by hand, besides the job's own. */
export const SUGGESTED_CATEGORIES = Object.keys(byCategory)
  .filter((k) => k !== "land" && k !== "after move-in")
  .map((k) =>
    k
      .split(" ")
      .map((w) => (w === "hoa" ? "HOA" : w === "&" ? "&" : w.replace(/^\(?[a-z]/, (c) => c.toUpperCase())))
      .join(" "),
  );
