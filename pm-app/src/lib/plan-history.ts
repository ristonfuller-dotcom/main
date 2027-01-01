// What past jobs say about a trade: what it cost, what earlier packages asked bidders
// for, and whole trades past jobs paid for that a plan set doesn't show. Staff only, and
// never sent to Claude: subs see a past item only after someone ticks it.
// Pure functions; plan-history-load.ts loads the rows.
import { TRADES, isOldStock } from "./trades";
import { UNDER_WAY, pricingGroup, tradeOf, type JobSummary } from "./cost-history";
import { itemKey } from "./scope-map";
import { isPlanLine } from "./scope-start";
import { tradeKey } from "./plan-scopes";

/** Which cost history trades say something about a bid trade. Names are shown as they are, so a combined one like "Plumbing and HVAC" can't pass for one trade. */
const COSTS_FOR: Record<string, RegExp> = {
  "Site work": /excavation|land development/i,
  Utilities: /utilit|\bwell\b|septic/i,
  Concrete: /concrete|sidewalk|flatwork/i,
  Framing: /framing|rough carpentry|lumber|truss/i,
  Roofing: /roof/i,
  Windows: /window|^doors/i,
  Siding: /siding/i,
  Plumbing: /plumb/i,
  Mechanical: /hvac/i,
  Electrical: /electric/i,
  "Fire sprinklers": /fire protection/i,
  Insulation: /insulat/i,
  Drywall: /drywall/i,
  Painting: /paint/i,
  Flooring: /floor/i,
  Cabinets: /cabinet/i,
  "Finish carpentry": /interior finishes|finish carpentry|^doors/i,
  Gutters: /gutter/i,
  Paving: /paving/i,
  Landscaping: /landscap/i,
  Cleaning: /clean/i,
};

export type PastCost = {
  jobId: string;
  job: string;
  buildingType: string;
  /** Still building: the amounts are the budget, or what's spent where that's higher. */
  building: boolean;
  lines: { name: string; amount: number; perSf: number | null }[];
};

/** What one trade cost on each past job. Jobs of the same kind of building come first. */
export function pastCosts(trade: string, jobs: JobSummary[], buildingType: string | null = null): PastCost[] {
  const known = TRADES.find((t) => tradeKey(t.trade) === tradeKey(trade));
  const own = tradeOf(trade).trade.toLowerCase();
  const fits = (name: string) => (known ? COSTS_FOR[known.trade].test(name) : name.toLowerCase() === own);
  const kind = buildingType ? pricingGroup(buildingType) : null;
  const other = (j: JobSummary) => (kind && pricingGroup(j.buildingType) === kind ? 0 : 1);
  return [...jobs]
    .sort((a, b) => other(a) - other(b))
    .map((j) => ({
      jobId: j.id,
      job: j.name,
      buildingType: j.buildingType,
      building: UNDER_WAY.includes(j.status),
      lines: [...j.byTrade]
        .filter(([name, amount]) => amount > 0 && fits(name))
        .sort((a, b) => b[1] - a[1])
        .map(([name, amount]) => ({ name, amount, perSf: j.squareFeet ? amount / j.squareFeet : null })),
    }))
    .filter((p) => p.lines.length);
}

/** The app's trades that past jobs paid for and that neither the drafts nor the job's packages have. */
export function missingTrades(have: string[], jobs: JobSummary[]): { trade: string; title: string; jobs: string[] }[] {
  const has = new Set(have.map(tradeKey));
  return TRADES.filter((t) => !has.has(tradeKey(t.trade)))
    .map((t) => ({ trade: t.trade, title: t.title, jobs: pastCosts(t.trade, jobs).map((p) => p.job) }))
    .filter((t) => t.jobs.length);
}

export type PastPackage = { trade: string | null; title: string; job: string; labels: string[] };
export const MAX_PAST_ITEMS = 30;

const words = (s: string) => itemKey(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2);

/** Scope lines from past packages for the trade that the draft doesn't have. The last job's come first, and start ticked. `past` is newest first. */
export function pastItems(trade: string, draft: string[], past: PastPackage[]): { label: string; jobs: string[]; last: boolean }[] {
  const lines = draft.map((d) => new Set(words(d)));
  const found = new Map<string, { label: string; jobs: string[]; last: boolean }>();
  const same = past.filter((p) => tradeKey(p.trade || p.title) === tradeKey(trade) && p.labels.length && !isOldStock(p.labels));
  for (const p of same) {
    for (const label of p.labels) {
      const key = itemKey(label);
      const w = words(label);
      // Already there when one line of the draft has every word of it.
      if (!key || isPlanLine(label) || lines.some((l) => w.length > 0 && w.every((x) => l.has(x)))) continue;
      const have = found.get(key) ?? { label, jobs: [], last: p === same[0] };
      if (!have.jobs.includes(p.job)) have.jobs.push(p.job);
      found.set(key, have);
    }
  }
  return [...found.values()].sort((a, b) => Number(b.last) - Number(a.last) || b.jobs.length - a.jobs.length).slice(0, MAX_PAST_ITEMS);
}
