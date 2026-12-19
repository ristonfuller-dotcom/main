// Projected final cost: what a job will cost when it's done, from what's
// already been spent plus what's still coming on each budget line.
// Plain functions so the budget page, job overview, Today page and the Claude
// connector all agree.

/** Where a line's projected number comes from, in words the screen can show. */
export type ProjectBasis = "finished" | "contract" | "committed" | "budget" | "spent";

export const BASIS_HELP: Record<ProjectBasis, string> = {
  finished: "Marked finished: no more bills coming",
  contract: "Spent + what's left on the sub's contract",
  committed: "Committed amount (or spent, if more)",
  budget: "Not awarded yet: counts the full budget",
  spent: "No budget: counts what's spent",
};

export type LineInput = {
  budget: number;
  committed: number;
  actual: number;
  /** Sum over this line's sub contracts of (contract amount - billed), never below 0. null = no contracts on the line. */
  openOnContracts: number | null;
  /** Marked "finished: no more bills", or the whole job is done. */
  finished: boolean;
};

export type LineForecast = { projected: number; toCome: number; basis: ProjectBasis };

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * One line's projected final cost.
 * - Finished line (or job done): what's spent.
 * - Awarded to a sub in the app: spent + what's left to bill on the contract.
 *   Leftover budget above the contract counts as savings.
 * - Committed some other way (typed in, Yardi import): the committed amount, or spent if more.
 * - Not awarded yet: the full budget, or spent if more.
 * - No budget at all: what's spent.
 */
export function projectLine(l: LineInput): LineForecast {
  const actual = l.actual;
  let projected: number;
  let basis: ProjectBasis;
  if (l.finished) {
    projected = actual;
    basis = "finished";
  } else if (l.openOnContracts !== null) {
    projected = actual + Math.max(0, l.openOnContracts);
    basis = "contract";
  } else if (l.committed > 0) {
    projected = Math.max(l.committed, actual);
    basis = "committed";
  } else if (l.budget > 0) {
    projected = Math.max(l.budget, actual);
    basis = "budget";
  } else {
    projected = actual;
    basis = "spent";
  }
  projected = r2(projected);
  return { projected, toCome: r2(projected - actual), basis };
}

export type JobForecast = {
  budget: number;
  spent: number;
  projected: number;
  toCome: number;
  /** budget - projected. Below 0 = projected over budget. */
  variance: number;
  /** Spent on categories that have no budget line at all (counted in projected). */
  unbudgeted: number;
  /** Lines projected over their own budget, biggest first. */
  overLines: { label: string; over: number }[];
};

/** Add up the lines into one job number. A job with no budget shows no variance warnings. */
export function jobForecast(lines: (LineInput & LineForecast & { label: string })[]): JobForecast {
  const sum = (f: (l: (typeof lines)[number]) => number) => r2(lines.reduce((s, l) => s + f(l), 0));
  const budget = sum((l) => l.budget);
  const projected = sum((l) => l.projected);
  const overLines = lines
    .filter((l) => l.budget > 0 && l.projected - l.budget >= 1)
    .map((l) => ({ label: l.label, over: r2(l.projected - l.budget) }))
    .sort((a, b) => b.over - a.over);
  return {
    budget,
    spent: sum((l) => l.actual),
    projected,
    toCome: sum((l) => l.toCome),
    variance: r2(budget - projected),
    unbudgeted: sum((l) => (l.budget > 0 || l.committed > 0 || l.openOnContracts !== null ? 0 : l.actual)),
    overLines,
  };
}

/** Over budget enough to flag: more than $1 and the budget exists. */
export const isOver = (f: Pick<JobForecast, "budget" | "variance">) => f.budget > 0 && f.variance <= -1;

/**
 * Widths (in % of the bar) for the Today money bar. The bar spans the budget,
 * or the projected cost when that's bigger.
 * black = billed (up to the budget), gold = still to come within the budget,
 * red = projected over the budget. What's left after them is expected savings.
 */
export function barParts(budget: number, billed: number, projected: number) {
  const scale = Math.max(budget, projected, billed, 0);
  if (scale <= 0) return { black: 0, gold: 0, red: 0, under: 0 };
  const over = Math.max(0, projected - budget);
  const black = Math.min(billed, budget > 0 ? budget : billed);
  const gold = Math.max(0, Math.min(projected, budget) - billed);
  const pct = (n: number) => Math.round((n / scale) * 1000) / 10;
  const under = Math.max(0, budget - Math.max(projected, billed));
  return { black: pct(black), gold: pct(gold), red: pct(over), under: pct(under) };
}
