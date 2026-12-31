/**
 * Cost types: every cost on a job is one of these, so its costs can be read
 * the way a developer does: land, hard costs, soft costs, interest, loan
 * fees, insurance and taxes, site running costs, and costs that are not job
 * cost at all (rental operations after move-in).
 *
 * A cost's type comes from its category (defaultType). One cost row can be
 * moved to another type on the Budget page; that choice is stored on the row
 * in cost_entries.cost_type (blank = use the category's type).
 *
 * "Not job cost" rows stay in the database and on the Budget page under their
 * own heading, but are left out of every job total. The database view
 * project_totals uses public.cost_counts(), which must follow the same rule
 * as countsAsJobCost() below (tests/cost-types.test.ts checks both).
 */
export const COST_TYPES = [
  "land",
  "hard",
  "soft",
  "interest",
  "loan_fees",
  "insurance_taxes",
  "site_running",
  "not_job_cost",
] as const;
export type CostType = (typeof COST_TYPES)[number];

/** The types that add up to a job's cost (everything but Not job cost). */
export const JOB_COST_TYPES = COST_TYPES.filter((t) => t !== "not_job_cost") as Exclude<CostType, "not_job_cost">[];

export const TYPE_LABEL: Record<CostType, string> = {
  land: "Land",
  hard: "Hard costs",
  soft: "Soft costs",
  interest: "Interest",
  loan_fees: "Loan fees and financing",
  insurance_taxes: "Insurance and taxes",
  site_running: "Site running costs",
  not_job_cost: "Not job cost (rental operations)",
};

export const TYPE_HELP: Record<CostType, string> = {
  land: "Land purchase and its closing costs",
  hard: "The building and site work: subs, materials, labor",
  soft: "Design, engineering, permits and fees, survey, legal, project management, admin and office, lease-up",
  interest: "Loan interest",
  loan_fees: "Loan closing costs, lender fees, appraisals, loan inspections",
  insurance_taxes: "Builders risk, liability, property tax, licenses",
  site_running: "Temp heat, power, utilities, equipment and toilet rentals, dumpsters, snow and HOA dues while building",
  not_job_cost: "Rental operations after move-in: left out of every job total",
};

export const isCostType = (s: unknown): s is CostType => typeof s === "string" && (COST_TYPES as readonly string[]).includes(s);

// Exact category names (lowercase) and their type.
const byCategory: Record<string, CostType> = {
  "land & closing": "land",
  land: "land",
  "loan interest": "interest",
  "interest & financing": "interest",
  "loan closing & fees": "loan_fees",
  "appraisal & loan costs": "loan_fees",
  insurance: "insurance_taxes",
  "taxes & fees": "insurance_taxes",
  "temp heat & fuel": "site_running",
  "temporary facilities": "site_running",
  "equipment and site rentals": "site_running",
  "dumpsters & cleanup": "site_running",
  "utilities (build)": "site_running",
  "snow removal": "site_running",
  "hoa dues": "site_running",
  "admin & office": "soft",
  advertising: "soft",
  "screening fees": "soft",
  "bank fees": "soft",
  "software & misc": "soft",
  "after move-in": "not_job_cost",
};

// For categories not in the list above. First match wins.
const RULES: [RegExp, CostType][] = [
  [/\binterest\b/, "interest"],
  [/\b(loan|lender|appraisal)s?\b/, "loan_fees"],
  [/architect|drafting|building design|design fee/, "soft"],
  // "engineered lumber" is a material, so only the word engineer/engineering/engineers.
  [/\bengineer(ing|s)?\b/, "soft"],
  [/permit|plan review|impact fee/, "soft"],
  [/survey/, "soft"],
  [/\bplans\b|printing|blueprint/, "soft"],
  [/legal|attorney/, "soft"],
  [/project manag/, "soft"],
];

// Only the ASCII spaces Postgres's [[:space:]] strips, so public.cost_counts() agrees.
const norm = (s: string | null | undefined) => (s ?? "").replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, "").toLowerCase();

/** The type a category's costs count under unless a row says otherwise. Unknown categories are hard costs. */
export function defaultType(category: string | null | undefined): CostType {
  const k = norm(category);
  if (byCategory[k]) return byCategory[k];
  // Keep in step with public.cost_counts(): the only category rule that leaves a cost out.
  if (k.startsWith("after move-in")) return "not_job_cost";
  for (const [re, t] of RULES) if (re.test(k)) return t;
  return "hard";
}

/** A cost row's type: the one picked for it, else its category's. */
export function effectiveType(c: { category: string | null | undefined; cost_type?: string | null }): CostType {
  return isCostType(c.cost_type) ? c.cost_type : defaultType(c.category);
}

export const countsAsJobCost = (c: { category: string | null | undefined; cost_type?: string | null }) =>
  effectiveType(c) !== "not_job_cost";

/**
 * A type from what a person or Claude typed: its key ("soft"), its name
 * ("Soft costs"), or a name used before December 2026, which can mean more
 * than one of today's types ("Construction" = hard + soft costs).
 */
export function parseCostTypes(s: string | null | undefined): CostType[] | null {
  const k = norm(s);
  if (!k) return null;
  if (isCostType(k)) return [k];
  const byLabel = COST_TYPES.find((t) => TYPE_LABEL[t].toLowerCase() === k);
  if (byLabel) return [byLabel];
  if (k === "not job cost") return ["not_job_cost"];
  return OLD_NAMES[k] ?? null;
}
const OLD_NAMES: Record<string, CostType[]> = {
  construction: ["hard", "soft"],
  "loan and financing": ["interest", "loan_fees"],
  "after move-in": ["not_job_cost"],
};

/** Names accepted by parseCostTypes, for a tool's input list. */
export const COST_TYPE_NAMES = [...COST_TYPES.map((t) => TYPE_LABEL[t]), ...Object.keys(OLD_NAMES).map((k) => k[0].toUpperCase() + k.slice(1))];

/**
 * One budget row's dollars split by type: what was spent, by each cost's own
 * type, plus whatever the row counts above that (a budget higher than what
 * was spent) under the category's type. The parts add up to `amount`.
 */
export function rowPortions(
  r: { label: string; actual: number; spentByType?: Partial<Record<CostType, number>> },
  amount: number,
): { type: CostType; amount: number }[] {
  const out = new Map<CostType, number>();
  const spent = r.spentByType ?? { [defaultType(r.label)]: r.actual };
  for (const t of COST_TYPES) if (spent[t]) out.set(t, spent[t]!);
  const extra = Math.round((amount - r.actual) * 100) / 100;
  if (extra) out.set(defaultType(r.label), (out.get(defaultType(r.label)) ?? 0) + extra);
  return [...out].filter(([, v]) => v).map(([type, v]) => ({ type, amount: Math.round(v * 100) / 100 }));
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
