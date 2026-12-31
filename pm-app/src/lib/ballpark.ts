// Ballpark a building from a short questionnaire: each past job's real costs,
// trade by trade, scaled by what drives that trade (bathrooms for plumbing,
// countertops for cabinets, footprint for the foundation), not only by square
// feet. Pure functions; the pages load the answers and the past jobs.
//
// Where the driver isn't known for both buildings, that share of the trade
// falls back to square feet, so an unanswered question never blocks a number.
import { effectiveType } from "./cost-groups";
import { round2 } from "./estimate-math";
import { wholeDollars } from "./format";
import { BUILDING_TYPES, NO_TYPE, normalizeType, pricingGroup, tradeOf, TRADE_SECTIONS, UNDER_WAY, type JobSummary } from "./cost-history";

export type Facts = Record<string, string | number>;

export type Question = {
  key: string;
  label: string;
  hint?: string;
  required?: boolean;
} & ({ kind: "number"; max: number } | { kind: "choice"; options: readonly string[] });

export const QUESTION_SECTIONS: { title: string; note?: string; questions: Question[] }[] = [
  {
    title: "The building",
    questions: [
      { key: "building_type", label: "What kind of building?", kind: "choice", options: BUILDING_TYPES },
      { key: "square_feet", label: "Total square feet", hint: "All units together", required: true, kind: "number", max: 10_000_000 },
      { key: "style", label: "Ranch or 2-story?", kind: "choice", options: ["Ranch (1 story)", "1.5-story", "2-story", "Split-level", "3-story"] },
      { key: "units", label: "How many homes or units?", hint: "1 for a single house", kind: "number", max: 10_000 },
      { key: "buildings", label: "How many buildings?", kind: "number", max: 1_000 },
      { key: "foundation", label: "Foundation", kind: "choice", options: ["Slab", "Crawlspace", "Crawlspace and slab", "Full basement", "Daylight basement", "Basement and slab"] },
      { key: "garage_stalls", label: "Garage stalls, total", hint: "0 for none", kind: "number", max: 10_000 },
    ],
  },
  {
    title: "The lot",
    questions: [
      { key: "lot_size", label: "Size of the lot", kind: "number", max: 1_000_000_000 },
      { key: "lot_unit", label: "Lot measured in", kind: "choice", options: ["Acres", "Square feet"] },
      { key: "water", label: "Water", kind: "choice", options: ["Well", "City or community"] },
      { key: "sewer", label: "Sewer", kind: "choice", options: ["Septic", "City or community"] },
      { key: "driveway", label: "Driveway and parking", kind: "choice", options: ["Gravel", "Paved"] },
    ],
  },
  {
    title: "Inside",
    note: "Count one home or unit, not the whole building. If units differ, use the average (2.5 is fine).",
    questions: [
      { key: "bedrooms", label: "Bedrooms", kind: "number", max: 100 },
      { key: "baths_full", label: "Full bathrooms", hint: "Master baths included", kind: "number", max: 100 },
      { key: "baths_master", label: "How many of those are master baths?", hint: "Attached to the main bedroom", kind: "number", max: 100 },
      { key: "baths_half", label: "Half baths", hint: "Toilet and sink only. 0 for none", kind: "number", max: 100 },
      { key: "counter_lf", label: "Kitchen countertop, linear feet", hint: "Along the wall, island not included", kind: "number", max: 1_000 },
      { key: "island", label: "Kitchen island?", kind: "choice", options: ["Yes", "No"] },
      { key: "island_length", label: "Island length, feet", hint: "Blank = 6 ft", kind: "number", max: 100 },
      { key: "island_width", label: "Island width, feet", hint: "Blank = 3 ft", kind: "number", max: 100 },
      { key: "counter_top", label: "Countertop material", kind: "choice", options: ["Laminate", "Quartz", "Granite", "Butcher block", "Other"] },
      { key: "finish", label: "Finish level", kind: "choice", options: ["Basic", "Mid-range", "High-end"] },
      { key: "heat", label: "Heat", kind: "choice", options: ["In-floor", "Forced air", "Baseboard", "Unit heaters", "Other"] },
    ],
  },
];

export const QUESTIONS: Question[] = QUESTION_SECTIONS.flatMap((s) => s.questions);

/** The answers from a form (or a saved row): known questions only. Problems are worded for the person. */
export function readFacts(get: (key: string) => unknown): { facts: Facts; problems: string[] } {
  const facts: Facts = {};
  const problems: string[] = [];
  for (const q of QUESTIONS) {
    const raw = String(get(q.key) ?? "").trim();
    if (!raw) {
      if (q.required) problems.push(`${q.label} is needed.`);
      continue;
    }
    if (q.kind === "choice") {
      // A job's own building type can be any text, so keep one that isn't on the list.
      if (q.options.includes(raw) || q.key === "building_type") facts[q.key] = raw.slice(0, 80);
      continue;
    }
    const v = /^[\d,]*\.?\d*$/.test(raw) ? Number(raw.replace(/,/g, "")) : NaN;
    if (!Number.isFinite(v) || v > q.max || (q.required && v <= 0)) problems.push(`${q.label} needs a number.`);
    else facts[q.key] = v;
  }
  if (Number(facts.baths_master ?? 0) > Number(facts.baths_full ?? Infinity)) {
    problems.push("There are more master baths than full bathrooms. Count master baths in both.");
  }
  return { facts, problems };
}

/** A job's own type, size and units win over the copy in its answers, so there is one place to change them. */
export function factsForJob(
  facts: Facts,
  job: { project_type?: string | null; square_feet?: number | string | null; units?: number | string | null },
): Facts {
  const out: Facts = { ...facts };
  delete out.building_type;
  delete out.square_feet;
  delete out.units;
  const type = normalizeType(job.project_type);
  if (type !== NO_TYPE) out.building_type = type;
  if (Number(job.square_feet) > 0) out.square_feet = Number(job.square_feet);
  if (Number(job.units) > 0) out.units = Number(job.units);
  return out;
}

const n = (f: Facts, k: string): number | null => (typeof f[k] === "number" ? (f[k] as number) : null);

const STORIES: Record<string, number> = { "Ranch (1 story)": 1, "1.5-story": 1.5, "2-story": 2, "Split-level": 2, "3-story": 3 };

/** Units or buildings: 1 when unanswered, except multifamily, where it really isn't known. */
const count = (f: Facts, k: "units" | "buildings"): number | null => n(f, k) || (f.building_type === "Multifamily" ? null : 1);

/** Kitchen countertop area in one home, sq ft: a 25.5 inch deep run plus the island. */
export function countertopSf(f: Facts): number | null {
  const lf = n(f, "counter_lf");
  if (lf === null) return null;
  const island = f.island === "Yes" ? (n(f, "island_length") || 6) * (n(f, "island_width") || 3) : 0;
  return round2((lf * 25.5) / 12 + island);
}

const perHome = (f: Facts, v: number | null) => {
  const units = count(f, "units");
  return v === null || units === null ? null : v * units;
};

/** Plumbing fixtures in one home: full bath 3, master bath 5, half bath 2, kitchen 2. */
export function fixtures(f: Facts): number | null {
  const full = n(f, "baths_full");
  if (full === null) return null;
  const master = Math.min(n(f, "baths_master") ?? 0, full);
  return (full - master) * 3 + master * 5 + (n(f, "baths_half") ?? 0) * 2 + 2;
}

/** What a trade's cost can follow. Each is the whole job's total, or null when the answers don't say. */
export const DRIVERS = {
  sf: { label: "square feet", needs: "Square feet", of: (f: Facts) => n(f, "square_feet") },
  footprint: {
    label: "ground-floor size",
    needs: "Ranch or 2-story",
    of: (f: Facts) => {
      const sf = n(f, "square_feet");
      const stories = STORIES[String(f.style ?? "")];
      return sf && stories ? sf / stories : null;
    },
  },
  lot: {
    label: "lot size",
    needs: "Lot size",
    of: (f: Facts) => {
      const v = n(f, "lot_size");
      return v === null ? null : f.lot_unit === "Square feet" ? v / 43_560 : v;
    },
  },
  fixtures: { label: "bathrooms and kitchens", needs: "Full bathrooms", of: (f: Facts) => perHome(f, fixtures(f)) },
  counters: { label: "countertops", needs: "Kitchen countertop length", of: (f: Facts) => perHome(f, countertopSf(f)) },
  bedrooms: { label: "bedrooms", needs: "Bedrooms", of: (f: Facts) => perHome(f, n(f, "bedrooms")) },
  units: { label: "number of homes", needs: "Number of homes or units", of: (f: Facts) => count(f, "units") },
  buildings: { label: "number of buildings", needs: "Number of buildings", of: (f: Facts) => count(f, "buildings") },
  flat: { label: "one per job", needs: "", of: () => 1 },
} as const;
export type Driver = keyof typeof DRIVERS;

const SITE_RUNNING = "Site running costs";
const CABINETS_AND_TOPS = "Cabinets and countertops";

/** A supplier's quote for kitchen countertops: what one kitchen costs, how much top is in it, and what is added per kitchen (sink cutout). */
export type CounterQuote = {
  supplier: string;
  quotedOn: string | null;
  material: string | null;
  kitchenPrice: number;
  kitchenSf: number;
  sinkPrice: number;
};

/** The quote's price for one square foot of top, sink cutout not included. */
export const quotePerSf = (q: CounterQuote) => q.kitchenPrice / q.kitchenSf;

/** Countertops for every home in the building at the quote's price. An unmeasured kitchen counts as one the size of the quote's. Null when the number of homes isn't known. */
export function quotedCountertops(q: CounterQuote, f: Facts): number | null {
  const sf = countertopSf(f);
  const one = sf === null ? q.kitchenPrice + q.sinkPrice : sf > 0 ? sf * quotePerSf(q) + q.sinkPrice : 0;
  const all = perHome(f, one);
  return all === null ? null : round2(all);
}

/**
 * What a job spent on countertops alone, from bills filed under cabinets and
 * countertops. A bill that also names cabinets can't be split, so it stays
 * with the cabinets.
 */
export function countertopSpend(bills: { category: string | null; cost_type?: string | null; description: string | null; amount: number | string }[]): number {
  return round2(
    bills
      .filter((b) => tradeOf(b.category ?? "").trade === CABINETS_AND_TOPS && effectiveType(b) === "hard")
      .filter((b) => {
        const says = `${b.category} ${b.description ?? ""}`;
        const own = /cabinet/i.test(b.category ?? "") ? (b.description ?? "") : says;
        return /counter ?-?tops?/i.test(own) && !/cabinet/i.test(own);
      })
      .reduce((t, b) => t + Number(b.amount), 0),
  );
}

/** What each trade's cost follows, as shares that add up to 1. Any trade not here follows square feet. */
export const TRADE_DRIVERS: Record<string, Partial<Record<Driver, number>>> = {
  "Concrete and foundation": { footprint: 1 },
  Roofing: { footprint: 1 },
  Trusses: { footprint: 1 },
  Gutters: { footprint: 1 },
  "Excavation and site work": { footprint: 0.75, lot: 0.25 },
  Landscaping: { footprint: 0.5, lot: 0.5 },
  Paving: { units: 1 },
  "Well and septic": { flat: 0.5, bedrooms: 0.5 },
  Well: { flat: 1 },
  Septic: { flat: 0.5, bedrooms: 0.5 },
  "Utilities and connections": { buildings: 1 },
  Plumbing: { sf: 0.5, fixtures: 0.5 },
  "Plumbing and HVAC": { sf: 0.5, fixtures: 0.5 },
  "Cabinets and countertops": { counters: 0.75, fixtures: 0.25 },
  Cabinets: { counters: 0.75, fixtures: 0.25 },
  Appliances: { units: 1 },
  "Doors and hardware": { sf: 0.5, bedrooms: 0.5 },
  Survey: { flat: 1 },
  "Permits, engineering and inspections": { buildings: 1 },
  "Permits and inspections": { buildings: 1 },
  Engineering: { buildings: 1 },
  "Architecture and design": { buildings: 1 },
  "Plans and printing": { flat: 1 },
};

/** How many times the past job's cost this building's trade should be, and which drivers had to fall back to square feet. */
export function scaleFor(trade: string, past: Facts, next: Facts): { factor: number; missing: Driver[] } {
  const sfRatio = (n(next, "square_feet") ?? 0) / (n(past, "square_feet") || Infinity);
  const missing: Driver[] = [];
  let factor = 0;
  for (const [d, share] of Object.entries(TRADE_DRIVERS[trade] ?? { sf: 1 }) as [Driver, number][]) {
    const a = DRIVERS[d].of(past);
    const b = DRIVERS[d].of(next);
    if (a !== null && a > 0 && b !== null) factor += share * (b / a);
    else {
      factor += share * sfRatio;
      missing.push(d);
    }
  }
  return { factor, missing };
}

/** Why a trade doesn't belong on this building, or null when it does. */
export function leftOut(trade: string, f: Facts): string | null {
  const cityWater = f.water === "City or community";
  const citySewer = f.sewer === "City or community";
  if (trade === "Well and septic" && cityWater && citySewer) return "city or community water and sewer";
  if (trade === "Well" && cityWater) return "city or community water";
  if (trade === "Septic" && citySewer) return "city or community sewer";
  if (trade === "Paving" && f.driveway === "Gravel") return "gravel driveway";
  return null;
}

/** Jobs a ballpark can be scaled from: finished or being built, with square feet and construction costs. */
export const canPrice = (j: JobSummary) => (j.status === "done" || UNDER_WAY.includes(j.status)) && !!j.squareFeet && j.byType.hard > 0;

/**
 * The past jobs to start from: the same type, else the same kind (another home
 * for a home, another commercial building for a shop). Never the other kind,
 * and none at all while this building's type is blank: the person can still
 * tick any job by hand.
 */
export function closestJobs(jobs: JobSummary[], type: string | number | undefined): { jobs: JobSummary[]; match: "type" | "kind" | "none" } {
  const t = normalizeType(type === undefined ? null : String(type));
  if (t === NO_TYPE) return { jobs: [], match: "none" };
  const same = jobs.filter((j) => j.buildingType === t);
  if (same.length) return { jobs: same, match: "type" };
  const kind = jobs.filter((j) => pricingGroup(j.buildingType) === pricingGroup(t));
  return kind.length ? { jobs: kind, match: "kind" } : { jobs: [], match: "none" };
}

export type PastBuilding = {
  job: JobSummary;
  facts: Facts;
  /** Spent on countertops alone (countertopSpend), when its bills say. */
  countertops?: number;
};

export type JobBallpark = {
  id: string;
  name: string;
  /** Trade -> what it cost on the past job and what it comes to here. */
  lines: Map<string, { past: number; here: number }>;
  construction: number;
  loanAndInsurance: number;
};

export type Ballpark = {
  jobs: JobBallpark[];
  trades: { trade: string; follows: string; fellBack: boolean }[];
  /** Average of what each past job points to, and the spread when there is more than one. */
  construction: number;
  low: number;
  high: number;
  perSf: number;
  loanAndInsurance: number;
  leftOut: { trade: string; why: string }[];
  /** Unanswered questions that would sharpen the number: about this building, and about each past job. */
  askHere: string[];
  askPast: { id: string; name: string; questions: string[] }[];
  /** Things the past jobs can't price. */
  cautions: string[];
};

const follows = (trade: string) => {
  const parts = Object.entries(TRADE_DRIVERS[trade] ?? { sf: 1 }) as [Driver, number][];
  if (parts.length === 1) return parts[0][0] === "flat" ? "Same as before, one per job" : `By ${DRIVERS[parts[0][0]].label}`;
  return parts
    .map(([d, s]) => `${s === 0.5 ? "half" : s === 0.25 ? "a quarter" : "three quarters"} ${d === "flat" ? "fixed" : `by ${DRIVERS[d].label}`}`)
    .join(", ")
    .replace(/^./, (c) => c.toUpperCase());
};

/**
 * With a countertop quote, a finished past job's countertop bills are taken out
 * and the quote's price goes in. That needs bills that say countertops:
 * otherwise the past cost already has them in it and the quote would count twice.
 * The price increase is for the past jobs' prices, so it isn't put on the quote.
 */
export function ballpark(next: Facts, past: PastBuilding[], increasePct = 0, quote: CounterQuote | null = null): Ballpark {
  const up = 1 + increasePct / 100;
  const sf = n(next, "square_feet") ?? 0;
  const out = new Map<string, string>();
  const fell = new Set<string>();
  const missing = new Map<string, Set<Driver>>();

  const quoted = quote && quotedCountertops(quote, next);
  let usedQuote = false;

  const jobs = past.map(({ job, facts, countertops }): JobBallpark => {
    const lines: JobBallpark["lines"] = new Map();
    const costs = new Map(job.byTrade);
    if (job.byType.site_running) costs.set(SITE_RUNNING, job.byType.site_running);
    const gaps = new Set<Driver>();
    const both = costs.get(CABINETS_AND_TOPS) ?? 0;
    // Still building: the budget may hold tops not billed yet, so it can't be split.
    if (quoted !== null && job.status === "done" && countertops && countertops > 0 && countertops <= both) {
      costs.delete(CABINETS_AND_TOPS);
      if (both > countertops) costs.set("Cabinets", round2(both - countertops));
      lines.set("Countertops", { past: countertops, here: quoted });
      usedQuote = true;
    }
    for (const [trade, cost] of costs) {
      const why = leftOut(trade, next);
      if (why) {
        out.set(trade, why);
        continue;
      }
      const s = scaleFor(trade, facts, next);
      if (s.missing.length) fell.add(trade);
      s.missing.forEach((d) => gaps.add(d));
      lines.set(trade, { past: cost, here: round2(cost * s.factor * up) });
    }
    missing.set(job.id, gaps);
    const loan = job.byType.interest + job.byType.loan_fees + job.byType.insurance_taxes;
    return {
      id: job.id,
      name: job.name,
      lines,
      construction: round2([...lines.values()].reduce((t, l) => t + l.here, 0)),
      loanAndInsurance: job.squareFeet ? round2((loan / job.squareFeet) * sf * up) : 0,
    };
  });

  const avg = (f: (j: JobBallpark) => number) => (jobs.length ? round2(jobs.reduce((t, j) => t + f(j), 0) / jobs.length) : 0);
  const order = (t: string) => (t === SITE_RUNNING ? TRADE_SECTIONS.length : TRADE_SECTIONS.indexOf(tradeOf(t).section));
  const biggest = (t: string) => Math.max(...jobs.map((j) => j.lines.get(t)?.here ?? 0));
  const trades = [...new Set(jobs.flatMap((j) => [...j.lines.keys()]))]
    .sort((a, b) => order(a) - order(b) || biggest(b) - biggest(a))
    .map((trade) => ({
      trade,
      follows: trade === "Countertops" && quote ? quoteFollows(quote, countertopSf(next) !== null) : follows(trade),
      fellBack: fell.has(trade),
    }));

  const construction = avg((j) => j.construction);
  const gapQuestions = (ds: Iterable<Driver>, f: Facts) => [...ds].filter((d) => !DRIVERS[d].of(f)).map((d) => whatToAsk(d, f));
  const allGaps = new Set([...missing.values()].flatMap((s) => [...s]));
  return {
    jobs,
    trades,
    construction,
    low: jobs.length ? Math.min(...jobs.map((j) => j.construction)) : 0,
    high: jobs.length ? Math.max(...jobs.map((j) => j.construction)) : 0,
    perSf: sf ? round2(construction / sf) : 0,
    loanAndInsurance: avg((j) => j.loanAndInsurance),
    leftOut: [...out].map(([trade, why]) => ({ trade, why })),
    // 0 is an answer for this building (no bedrooms), but can't be scaled from on a past one.
    askHere: [...new Set([...allGaps].filter((d) => DRIVERS[d].of(next) === null).map((d) => whatToAsk(d, next)))],
    askPast: past
      .map(({ job, facts }) => ({ id: job.id, name: job.name, questions: [...new Set(gapQuestions(missing.get(job.id) ?? [], facts))] }))
      .filter((p) => p.questions.length),
    cautions: cautions(next, past, usedQuote ? quote : null),
  };
}

const quoteFollows = (q: CounterQuote, measured: boolean) => {
  const sink = q.sinkPrice ? `, plus ${wholeDollars(q.sinkPrice)} a sink` : "";
  return measured ? `${q.supplier} quote: ${wholeDollars(quotePerSf(q))} a sq ft of top${sink}` : `${q.supplier} quote: one kitchen the size it was for${sink}`;
};

/** The question still to answer for a driver: per-home counts also need the number of homes. */
function whatToAsk(d: Driver, f: Facts): string {
  const own = d === "fixtures" ? n(f, "baths_full") : d === "counters" ? n(f, "counter_lf") : d === "bedrooms" ? n(f, "bedrooms") : null;
  return own ? DRIVERS.units.needs : DRIVERS[d].needs;
}

/** Differences that change the price but that past costs can't put a number on. */
function cautions(next: Facts, past: PastBuilding[], quote: CounterQuote | null): string[] {
  const list: string[] = [];
  const type = next.building_type;
  for (const { job } of past) {
    if (type && pricingGroup(String(type)) !== pricingGroup(job.buildingType)) list.push(`${job.name} is a different kind of building (${job.buildingType}). Untick it below unless you mean to use it.`);
  }
  const sf = n(next, "square_feet") ?? 0;
  for (const { job, facts } of past) {
    const pastSf = job.squareFeet ?? 0;
    if (sf && pastSf / sf >= 3) list.push(`${job.name} is ${Math.round(pastSf / sf)} times bigger. Small buildings usually cost more per square foot, so expect this to run low.`);
    else if (pastSf && sf / pastSf >= 3) list.push(`${job.name} is ${Math.round(sf / pastSf)} times smaller. Big buildings usually cost less per square foot, so expect this to run high.`);
    for (const [k, label] of [
      ["foundation", "foundation"],
      ["heat", "heat"],
      ["counter_top", "countertops"],
      ["finish", "finish level"],
    ]) {
      if (k === "counter_top" && quote) continue;
      if (next[k] && facts[k] && next[k] !== facts[k]) {
        list.push(`Different ${label}: ${String(next[k]).toLowerCase()} here, ${String(facts[k]).toLowerCase()} on ${job.name}. The price is not adjusted for that.`);
      }
    }
    const garage = n(next, "garage_stalls");
    const pastGarage = n(facts, "garage_stalls");
    if (garage !== null && pastGarage !== null && (garage > 0) !== (pastGarage > 0)) {
      list.push(garage > 0 ? `This one has a garage and ${job.name} didn't. The garage is not priced.` : `${job.name} had a garage and this one doesn't, so expect this to run high.`);
    }
    const has = (re: RegExp) => [...job.byTrade.keys()].some((t) => re.test(t));
    if (next.water === "Well" && !has(/^Well/)) list.push(`${job.name} has no well cost, so a well is not in its number.`);
    if (next.sewer === "Septic" && !has(/[Ss]eptic/)) list.push(`${job.name} has no septic cost, so a septic is not in its number.`);
    if (next.driveway === "Paved" && !has(/^Paving$/)) list.push(`${job.name} has no paving cost, so paving is not in its number.`);
    if (UNDER_WAY.includes(job.status)) list.push(`${job.name} is still being built, so its costs are the budget, or what was spent where that is higher.`);
  }
  if (quote) {
    list.push(`The ${quote.supplier} quote is for kitchen countertops. Bathroom vanity tops are not in this number.`);
    if (next.counter_top && quote.material && next.counter_top !== quote.material) {
      list.push(`Different countertops: ${String(next.counter_top).toLowerCase()} here, ${quote.material.toLowerCase()} in the ${quote.supplier} quote. The price is not adjusted for that.`);
    }
  }
  return [...new Set(list)];
}

/** The questions to count as answered or not: the island's size and the lot's unit only go with another answer. */
export const COUNTED = QUESTIONS.filter((q) => !["lot_unit", "island_length", "island_width"].includes(q.key));
export const answered = (f: Facts) => COUNTED.filter((q) => f[q.key] !== undefined).length;
