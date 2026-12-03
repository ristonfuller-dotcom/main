// Price-per-square-foot math for the bid helper. Pure functions, so they are
// easy to test; the page loads past jobs and hands their numbers in here.
import { round2 } from "./estimate-math";

export type PastJob = {
  id: string;
  name: string;
  squareFeet: number;
  units: number | null;
  projectType: string | null;
  basis: "actual" | "budget";
  /** Dollars per budget category, already chosen by basis. */
  byCategory: Map<string, number>;
};

export type CategoryStat = {
  category: string;
  /** $/sf on each job that has this category (job id -> $/sf). */
  perJob: Map<string, number>;
  avg: number; // average $/sf across jobs that have the category
  min: number;
  max: number;
  jobsWithIt: number;
  suggested: number; // avg $/sf × new sf × (1 + escalation)
};

export type BidSuggestion = {
  jobs: { id: string; name: string; squareFeet: number; total: number; perSf: number; perUnit: number | null; basis: string }[];
  categories: CategoryStat[];
  avgPerSf: number;
  total: number;
  perUnit: number | null;
};

const SKIP = new Set(["uncategorized"]);

/**
 * Average each category's $/sf over the jobs that have it, then scale to the
 * new job's square footage. A category missing from a job is left out of its
 * average rather than counted as zero, so one job without a well doesn't halve
 * the well price; the "jobs" column shows how many jobs back each number.
 */
export function suggestBid(
  jobs: PastJob[],
  opts: { squareFeet: number; units?: number | null; escalationPct?: number; includeUncategorized?: boolean },
): BidSuggestion {
  const factor = 1 + (opts.escalationPct ?? 0) / 100;
  const usable = jobs.filter((j) => j.squareFeet > 0);
  const cats = new Map<string, Map<string, number>>();
  for (const j of usable) {
    for (const [cat, amount] of j.byCategory) {
      if (!amount) continue;
      if (!opts.includeUncategorized && SKIP.has(cat.trim().toLowerCase())) continue;
      const m = cats.get(cat) ?? new Map<string, number>();
      m.set(j.id, (m.get(j.id) ?? 0) + amount / j.squareFeet);
      cats.set(cat, m);
    }
  }
  const categories: CategoryStat[] = [...cats.entries()]
    .map(([category, perJob]) => {
      const vals = [...perJob.values()];
      const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
      return {
        category,
        perJob,
        avg: round2(avg),
        min: round2(Math.min(...vals)),
        max: round2(Math.max(...vals)),
        jobsWithIt: vals.length,
        suggested: round2(avg * opts.squareFeet * factor),
      };
    })
    .sort((a, b) => b.suggested - a.suggested);

  const total = round2(categories.reduce((s, c) => s + c.suggested, 0));
  const units = opts.units && opts.units > 0 ? opts.units : null;
  return {
    jobs: usable.map((j) => {
      const t = [...j.byCategory.entries()]
        .filter(([c]) => opts.includeUncategorized || !SKIP.has(c.trim().toLowerCase()))
        .reduce((s, [, v]) => s + v, 0);
      return {
        id: j.id,
        name: j.name,
        squareFeet: j.squareFeet,
        total: round2(t),
        perSf: round2(t / j.squareFeet),
        perUnit: j.units ? round2(t / j.units) : null,
        basis: j.basis,
      };
    }),
    categories,
    avgPerSf: opts.squareFeet > 0 ? round2(total / opts.squareFeet) : 0,
    total,
    perUnit: units ? round2(total / units) : null,
  };
}
