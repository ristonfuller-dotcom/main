// Historical cost report: what past jobs really cost, by cost type and by
// trade, per square foot, so the next job can be priced from real numbers.
// Pure functions; the page loads each job's budget rows and hands them in.
import { round2 } from "./estimate-math";
import { JOB_COST_TYPES, defaultType, type CostType } from "./cost-groups";

type JobCostType = Exclude<CostType, "not_job_cost">;

/** Building types offered on a job. Any other text typed in is kept as its own type. */
export const BUILDING_TYPES = [
  "Residential (single family)",
  "Multifamily",
  "Commercial office",
  "Commercial flex warehouse",
  "Land development",
  "Shop / garage",
  "Mixed use",
  "Remodel",
] as const;

export const NO_TYPE = "No building type yet";

// Names the job form offered before December 2026, and spelling variants, folded into the list above.
const TYPE_ALIASES: Record<string, string> = {
  "single family": "Residential (single family)",
  residential: "Residential (single family)",
  duplex: "Multifamily",
  triplex: "Multifamily",
  "4-plex": "Multifamily",
  fourplex: "Multifamily",
  "four-plex": "Multifamily",
  apartments: "Multifamily",
  "garage / shop": "Shop / garage",
  "flex warehouse": "Commercial flex warehouse",
  "office warehouse": "Commercial flex warehouse",
  warehouse: "Commercial flex warehouse",
  "office building": "Commercial office",
  "site work": "Land development",
};

/** One spelling per building type, so "multifamily" and "Multifamily" average together. Blank = no type. */
export function normalizeType(t: string | null | undefined): string {
  const k = (t ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!k) return NO_TYPE;
  return BUILDING_TYPES.find((b) => b.toLowerCase() === k) ?? TYPE_ALIASES[k] ?? (t ?? "").trim();
}

/**
 * Which jobs may price each other. Homes (houses and multifamily) never mix
 * with commercial buildings (offices, warehouses, shops); anything else, like
 * land development or a blank type, only goes with its own kind.
 */
export function pricingGroup(t: string | null | undefined): string {
  const type = normalizeType(t);
  if (/resid|multi.?family|\bhomes?\b|\bhouses?\b|town ?(home|house)|\w-?plex\b|apartment|condo|cabin/i.test(type)) return "Homes";
  if (/commercial|office|warehouse|shop|garage|retail|industrial/i.test(type)) return "Commercial and shops";
  return type;
}

/** True when an average over these building types would mix kinds that shouldn't price each other. */
export const mixesKinds = (types: (string | null | undefined)[]) => new Set(types.map(pricingGroup)).size > 1;

/**
 * The jobs to show: those of the picked type, and of those the ones ticked.
 * Ticks left over from another type are ignored; when none apply, all jobs of the type show.
 */
export function pickJobs<J extends { id: string; buildingType: string }>(all: J[], type: string, chosen: string[]): J[] {
  const ofType = all.filter((j) => !type || j.buildingType === type);
  const ticked = ofType.filter((j) => chosen.includes(j.id));
  return ticked.length ? ticked : ofType;
}

/** Trade sections, in the order the report shows them. */
export const TRADE_SECTIONS = ["Soft costs", "Site and land development", "Building", "Not sorted yet"] as const;
export type TradeSection = (typeof TRADE_SECTIONS)[number];

// First match wins, so combined names ("Well & Septic") come before single ones.
const TRADE_RULES: [RegExp, string, TradeSection][] = [
  [/architect|drafting|building design|design fee/, "Architecture and design", "Soft costs"],
  [/permit.*engineer|engineer.*(permit|inspect)/, "Permits, engineering and inspections", "Soft costs"],
  // Engineered lumber, trusses and joists are materials, not engineering.
  [/truss/, "Trusses", "Building"],
  [/engineered|lumber|building material|\bjoists?\b|\bbeams?\b/, "Lumber and materials", "Building"],
  [/\bengineer(ing|s)?\b/, "Engineering", "Soft costs"],
  [/permit|inspection|plan review|impact fee/, "Permits and inspections", "Soft costs"],
  [/survey/, "Survey", "Soft costs"],
  [/plans|printing|blueprint/, "Plans and printing", "Soft costs"],
  [/project manag|supervis|general conditions/, "Project management", "Soft costs"],
  [/legal|attorney/, "Legal", "Soft costs"],
  [/well.*septic|septic.*well/, "Well and septic", "Site and land development"],
  [/\bwells?\b|water well|drilling/, "Well", "Site and land development"],
  [/septic|drain ?field|leach/, "Septic", "Site and land development"],
  [/land develop|subdivi|platting|\broads?\b|storm ?(drain|water)/, "Land development", "Site and land development"],
  [
    /excavat|site ?work|earthwork|dirt work|\bgrading\b|gravel|\bclearing\b/,
    "Excavation and site work",
    "Site and land development",
  ],
  [/utilit|water.*sewer|sewer/, "Utilities and connections", "Site and land development"],
  [/paving|asphalt|driveway/, "Paving", "Site and land development"],
  [/landscap/, "Landscaping", "Site and land development"],
  [/foundation|concrete|footing/, "Concrete and foundation", "Building"],
  [/framing.*siding/, "Framing and siding", "Building"],
  [/fram/, "Framing", "Building"],
  [/siding/, "Siding", "Building"],
  [/\broof/, "Roofing", "Building"],
  [/window/, "Windows", "Building"],
  [/^steel\b|\bmetals\b|awning/, "Steel and metals", "Building"],
  [/(overhead|garage) door/, "Overhead doors", "Building"],
  [/\bdoors?\b|hardware/, "Doors and hardware", "Building"],
  [/plumb.*(hvac|heat|mech)/, "Plumbing and HVAC", "Building"],
  [/plumb/, "Plumbing", "Building"],
  [/hvac|mechanical|heating/, "HVAC", "Building"],
  [/\bfire\b|fire ?(sprinkler|alarm|safety)/, "Fire protection", "Building"],
  [/electric/, "Electrical", "Building"],
  [/insulat/, "Insulation", "Building"],
  [/drywall.*paint/, "Drywall and paint", "Building"],
  [/drywall/, "Drywall", "Building"],
  [/paint/, "Painting", "Building"],
  [/floor/, "Flooring", "Building"],
  [/cabinet|counter/, "Cabinets and countertops", "Building"],
  [/appliance/, "Appliances", "Building"],
  [/gutter/, "Gutters", "Building"],
  [/finish|trim|millwork/, "Interior finishes", "Building"],
  [/clean/, "Cleaning", "Building"],
  [/suppl|tools/, "Supplies and small tools", "Building"],
  [/in-?house|labor/, "In-house labor", "Building"],
  [/^uncategori[sz]ed$|^not sorted yet$/, "Not sorted yet", "Not sorted yet"],
];

/** True when a category matches one of the standard trades (so it lines up across jobs). */
export function isStandardTrade(category: string): boolean {
  const k = category.trim().toLowerCase() || "uncategorized";
  return TRADE_RULES.some(([re]) => re.test(k));
}

/** The trade a construction cost category counts under, so jobs that named it differently line up. */
export function tradeOf(category: string): { trade: string; section: TradeSection } {
  const k = category.trim().toLowerCase() || "uncategorized";
  for (const [re, trade, section] of TRADE_RULES) if (re.test(k)) return { trade, section };
  return { trade: category.trim(), section: "Building" };
}

export type HistoryJob = {
  id: string;
  name: string;
  status: string;
  buildingType: string | null;
  squareFeet: number | null;
  units: number | null;
  /**
   * Dollars per budget category (spent, or the expected final for jobs still
   * building), split by cost type where the category's costs were moved to
   * other types (type left out = the category's own type).
   */
  rows: { label: string; amount: number; type?: CostType }[];
  /** Spent on the job but marked Not job cost: shown, never added in. */
  notJobCost?: number;
};

export type JobSummary = {
  id: string;
  name: string;
  status: string;
  buildingType: string;
  squareFeet: number | null;
  units: number | null;
  byType: Record<JobCostType, number>;
  /** Every job cost: the same as "Spent" on its Budget page (Not job cost left out). */
  buildCost: number;
  /** Left out as Not job cost (rental operations). */
  notJobCost: number;
  /** Hard and soft costs by trade. */
  byTrade: Map<string, number>;
};

export type TradeRow = {
  trade: string;
  section: TradeSection;
  perJob: Map<string, number>; // job id -> dollars
  /** Total $ ÷ total sq ft over the jobs that have this trade and square feet. */
  perSf: number | null;
  low: number | null;
  high: number | null;
  jobsWithIt: number;
};

export type TypeAverage = {
  buildingType: string;
  jobs: number;
  jobsWithSf: number;
  squareFeet: number;
  /** Total $ ÷ total sq ft for each cost type, jobs without square feet left out. */
  perSf: Record<JobCostType, number | null>;
  buildPerSf: number | null;
  buildCost: number;
};

const zeroTypes = () => Object.fromEntries(JOB_COST_TYPES.map((t) => [t, 0])) as Record<JobCostType, number>;
const perSf = (amount: number, sf: number) => (sf > 0 ? round2(amount / sf) : null);

export function summarizeJob(j: HistoryJob): JobSummary {
  const byType = zeroTypes();
  const byTrade = new Map<string, number>();
  let notJobCost = j.notJobCost ?? 0;
  for (const r of j.rows) {
    if (!r.amount) continue;
    const t = r.type ?? defaultType(r.label);
    if (t === "not_job_cost") {
      notJobCost += r.amount;
      continue;
    }
    byType[t] += r.amount;
    if (t === "hard" || t === "soft") {
      const { trade } = tradeOf(r.label);
      byTrade.set(trade, (byTrade.get(trade) ?? 0) + r.amount);
    }
  }
  for (const t of JOB_COST_TYPES) byType[t] = round2(byType[t]);
  for (const [t, v] of byTrade) byTrade.set(t, round2(v));
  const buildCost = round2(JOB_COST_TYPES.reduce((s, t) => s + byType[t], 0));
  return {
    id: j.id,
    name: j.name,
    status: j.status,
    buildingType: normalizeType(j.buildingType),
    squareFeet: j.squareFeet && j.squareFeet > 0 ? j.squareFeet : null,
    units: j.units && j.units > 0 ? j.units : null,
    byType,
    buildCost,
    notJobCost: round2(notJobCost),
    byTrade,
  };
}

/** One row per trade across the jobs. A trade a job doesn't have is left out of its average, not counted as zero. */
export function tradeRows(jobs: JobSummary[]): TradeRow[] {
  const trades = new Map<string, TradeRow>();
  for (const j of jobs) {
    for (const [trade, amount] of j.byTrade) {
      const row =
        trades.get(trade) ??
        ({
          trade,
          section: tradeOf(trade).section,
          perJob: new Map(),
          perSf: null,
          low: null,
          high: null,
          jobsWithIt: 0,
        } as TradeRow);
      row.perJob.set(j.id, amount);
      trades.set(trade, row);
    }
  }
  for (const row of trades.values()) {
    row.jobsWithIt = row.perJob.size;
    const withSf = jobs.filter((j) => j.squareFeet && row.perJob.has(j.id));
    const dollars = withSf.reduce((s, j) => s + (row.perJob.get(j.id) ?? 0), 0);
    const sf = withSf.reduce((s, j) => s + (j.squareFeet ?? 0), 0);
    row.perSf = perSf(dollars, sf);
    const each = withSf.map((j) => (row.perJob.get(j.id) ?? 0) / (j.squareFeet ?? 1));
    row.low = each.length ? round2(Math.min(...each)) : null;
    row.high = each.length ? round2(Math.max(...each)) : null;
  }
  const order = (s: TradeSection) => TRADE_SECTIONS.indexOf(s);
  const total = (r: TradeRow) => [...r.perJob.values()].reduce((s, v) => s + v, 0);
  return [...trades.values()].sort((a, b) => order(a.section) - order(b.section) || total(b) - total(a));
}

/**
 * Trade averages with homes and commercial buildings kept apart: one entry per
 * kind that has square feet to average over, homes first.
 */
export function tradeAveragesByKind(jobs: JobSummary[]): { kind: string; label: string; jobs: number; byTrade: Map<string, TradeRow> }[] {
  const all = [...new Set(jobs.map((j) => pricingGroup(j.buildingType)))];
  const order = (k: string) => (k === "Homes" ? 0 : k === NO_TYPE ? 2 : 1);
  return all
    .map((kind) => ({ kind, of: jobs.filter((j) => pricingGroup(j.buildingType) === kind) }))
    .filter((k) => k.of.some((j) => j.squareFeet))
    .sort((a, b) => order(a.kind) - order(b.kind) || a.kind.localeCompare(b.kind))
    .map(({ kind, of }) => ({
      kind,
      label: all.length === 1 ? "Average" : `${kind} average`,
      jobs: of.length,
      byTrade: new Map(tradeRows(of).map((r) => [r.trade, r])),
    }));
}

/**
 * Average $/sf by building type, weighted by size (all dollars ÷ all square
 * feet), so one small job doesn't count as much as a big one. Jobs without
 * square feet are counted in "jobs" but left out of the $/sf numbers.
 */
export function typeAverages(jobs: JobSummary[]): TypeAverage[] {
  const byType = new Map<string, JobSummary[]>();
  for (const j of jobs) byType.set(j.buildingType, [...(byType.get(j.buildingType) ?? []), j]);
  return [...byType.entries()]
    .map(([buildingType, list]) => {
      const withSf = list.filter((j) => j.squareFeet);
      const sf = withSf.reduce((s, j) => s + (j.squareFeet ?? 0), 0);
      const sum = (f: (j: JobSummary) => number) => withSf.reduce((s, j) => s + f(j), 0);
      const groups = Object.fromEntries(
        JOB_COST_TYPES.map((t) => [
          t,
          perSf(
            sum((j) => j.byType[t]),
            sf,
          ),
        ]),
      ) as Record<JobCostType, number | null>;
      return {
        buildingType,
        jobs: list.length,
        jobsWithSf: withSf.length,
        squareFeet: sf,
        perSf: groups,
        buildPerSf: perSf(
          sum((j) => j.buildCost),
          sf,
        ),
        buildCost: round2(list.reduce((s, j) => s + j.buildCost, 0)),
      };
    })
    .sort((a, b) =>
      a.buildingType === NO_TYPE ? 1 : b.buildingType === NO_TYPE ? -1 : a.buildingType.localeCompare(b.buildingType),
    );
}

/** Jobs under way, whose budget is a real expected cost (not a lead's or bid's estimate). */
export const UNDER_WAY = ["signed", "active", "punch_list"];

/**
 * The dollars per budget row a job counts with: what was spent. With
 * "expected", a job under way counts its budget where that is higher than
 * what was spent so far. Leads and bids never count their budget.
 */
export function rowAmount(r: { budget: number; actual: number }, status: string, expected: boolean): number {
  if (!expected || !UNDER_WAY.includes(status)) return r.actual;
  return Math.max(r.budget, r.actual);
}

export { perSf as dollarsPerSf };
