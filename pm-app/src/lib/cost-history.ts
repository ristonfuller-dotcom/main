// Historical cost report: what past jobs really cost, by cost type and by
// trade, per square foot, so the next job can be priced from real numbers.
// Pure functions; the page loads each job's budget rows and hands them in.
import { round2 } from "./estimate-math";
import { COST_GROUPS, costGroup, type CostGroup } from "./cost-groups";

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

/** Trade sections, in the order the report shows them. */
export const TRADE_SECTIONS = ["Soft costs", "Site and land development", "Building", "Not sorted yet"] as const;
export type TradeSection = (typeof TRADE_SECTIONS)[number];

// First match wins, so combined names ("Well & Septic") come before single ones.
const TRADE_RULES: [RegExp, string, TradeSection][] = [
  [/architect|drafting|building design|design fee/, "Architecture and design", "Soft costs"],
  [/permit.*engineer|engineer.*(permit|inspect)/, "Permits, engineering and inspections", "Soft costs"],
  [/engineer/, "Engineering", "Soft costs"],
  [/permit|inspection|plan review|impact fee/, "Permits and inspections", "Soft costs"],
  [/survey/, "Survey", "Soft costs"],
  [/plans|printing|blueprint/, "Plans and printing", "Soft costs"],
  [/project manag|supervis|general conditions/, "Project management", "Soft costs"],
  [/legal|attorney/, "Legal", "Soft costs"],
  [/well.*septic|septic.*well/, "Well and septic", "Site and land development"],
  [/\bwells?\b|water well|drilling/, "Well", "Site and land development"],
  [/septic|drain ?field|leach/, "Septic", "Site and land development"],
  [/land develop|subdivi|platting|\broads?\b|storm ?(drain|water)/, "Land development", "Site and land development"],
  [/excavat|site ?work|earthwork|dirt work|grading|gravel|clearing/, "Excavation and site work", "Site and land development"],
  [/utilit|water.*sewer|sewer/, "Utilities and connections", "Site and land development"],
  [/paving|asphalt|driveway/, "Paving", "Site and land development"],
  [/landscap/, "Landscaping", "Site and land development"],
  [/foundation|concrete|footing/, "Concrete and foundation", "Building"],
  [/framing.*siding/, "Framing and siding", "Building"],
  [/fram/, "Framing", "Building"],
  [/truss/, "Trusses", "Building"],
  [/lumber|building material/, "Lumber and materials", "Building"],
  [/siding/, "Siding", "Building"],
  [/roof/, "Roofing", "Building"],
  [/window/, "Windows", "Building"],
  [/door|hardware/, "Doors and hardware", "Building"],
  [/plumb.*(hvac|heat|mech)/, "Plumbing and HVAC", "Building"],
  [/plumb/, "Plumbing", "Building"],
  [/hvac|mechanical|heating/, "HVAC", "Building"],
  [/fire|sprinkler/, "Fire protection", "Building"],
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
  /** Dollars per budget category (spent, or the expected final for jobs still building). */
  rows: { label: string; amount: number }[];
};

export type JobSummary = {
  id: string;
  name: string;
  status: string;
  buildingType: string;
  squareFeet: number | null;
  units: number | null;
  byGroup: Record<CostGroup, number>;
  /** Everything except After move-in. */
  buildCost: number;
  /** Every cost on the job, After move-in included: the same as "Spent" on its Budget page. */
  totalCost: number;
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
  perSf: Record<CostGroup, number | null>;
  buildPerSf: number | null;
  buildCost: number;
};

const zeroGroups = () => Object.fromEntries(COST_GROUPS.map((g) => [g, 0])) as Record<CostGroup, number>;
const perSf = (amount: number, sf: number) => (sf > 0 ? round2(amount / sf) : null);

export function summarizeJob(j: HistoryJob): JobSummary {
  const byGroup = zeroGroups();
  const byTrade = new Map<string, number>();
  for (const r of j.rows) {
    if (!r.amount) continue;
    const g = costGroup(r.label);
    byGroup[g] += r.amount;
    if (g === "Construction") {
      const { trade } = tradeOf(r.label);
      byTrade.set(trade, (byTrade.get(trade) ?? 0) + r.amount);
    }
  }
  for (const g of COST_GROUPS) byGroup[g] = round2(byGroup[g]);
  for (const [t, v] of byTrade) byTrade.set(t, round2(v));
  const buildCost = round2(COST_GROUPS.filter((g) => g !== "After move-in").reduce((s, g) => s + byGroup[g], 0));
  const totalCost = round2(buildCost + byGroup["After move-in"]);
  return {
    id: j.id,
    name: j.name,
    status: j.status,
    buildingType: j.buildingType?.trim() || NO_TYPE,
    squareFeet: j.squareFeet && j.squareFeet > 0 ? j.squareFeet : null,
    units: j.units && j.units > 0 ? j.units : null,
    byGroup,
    buildCost,
    totalCost,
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
        ({ trade, section: tradeOf(trade).section, perJob: new Map(), perSf: null, low: null, high: null, jobsWithIt: 0 } as TradeRow);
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
      const groups = Object.fromEntries(COST_GROUPS.map((g) => [g, perSf(sum((j) => j.byGroup[g]), sf)])) as Record<
        CostGroup,
        number | null
      >;
      return {
        buildingType,
        jobs: list.length,
        jobsWithSf: withSf.length,
        squareFeet: sf,
        perSf: groups,
        buildPerSf: perSf(sum((j) => j.buildCost), sf),
        buildCost: round2(list.reduce((s, j) => s + j.buildCost, 0)),
      };
    })
    .sort((a, b) => (a.buildingType === NO_TYPE ? 1 : b.buildingType === NO_TYPE ? -1 : a.buildingType.localeCompare(b.buildingType)));
}

/**
 * The dollars per budget row a job counts with. Finished jobs use what was
 * spent. A job still building uses what was spent, or with "expected" the
 * budget where it is higher than what was spent so far.
 */
export function rowAmount(r: { budget: number; actual: number }, done: boolean, expected: boolean): number {
  if (done || !expected) return r.actual;
  return Math.max(r.budget, r.actual);
}

export { perSf as dollarsPerSf };
