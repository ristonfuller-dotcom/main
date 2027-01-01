import type { createClient } from "./supabase/server";
import { round2 } from "./estimate-math";
import { jobForecast, projectLine, type JobForecast, type ProjectBasis } from "./forecast";
import { JOB_COST_TYPES, defaultType, effectiveType, rowPortions, type CostType } from "./cost-groups";

type DB = Awaited<ReturnType<typeof createClient>>;

export type BudgetRow = {
  id: string | null; // null for actual costs whose category isn't in the budget
  label: string;
  category: string | null;
  sort: number;
  budget: number;
  committed: number;
  actual: number;
  drawn: number; // submitted + funded draws
  remaining: number; // budget - actual
  source: string | null;
  finished: boolean; // marked "no more bills coming"
  openOnContracts: number | null; // left to bill on this line's sub contracts; null = none
  projected: number; // projected final cost (src/lib/forecast.ts)
  toCome: number; // projected - actual
  basis: ProjectBasis;
  /** False for a "Not job cost" row: its line's category is After move-in, or it holds costs moved to Not job cost. */
  jobCost: boolean;
  /** What was spent on this row, by each cost's type. Adds up to actual. */
  spentByType: Partial<Record<CostType, number>>;
  /** The part of actual that bills split by trade put on another trade than this row's. */
  otherTrades: { label: string; type: CostType; amount: number }[];
};

export type TypeTotal = { type: Exclude<CostType, "not_job_cost">; budget: number; spent: number };

export type BudgetSummary = {
  /** The rows that count toward the job's cost, in budget order. */
  rows: BudgetRow[];
  /** The rows that don't (Not job cost): After move-in lines and costs moved to Not job cost. */
  notJobCostRows: BudgetRow[];
  /** Both, in budget order: for draws, which keep every line they were drawn on. */
  allRows: BudgetRow[];
  /** Job-cost rows only, except drawn, which counts every line's draws. */
  totals: Pick<BudgetRow, "budget" | "committed" | "actual" | "drawn" | "remaining" | "projected" | "toCome">;
  /** Spent and budget per cost type, job-cost types only, in COST_TYPES order. */
  byType: TypeTotal[];
  /** What was left out as Not job cost: spent, its budget lines' budget, and how many cost rows. */
  excluded: { actual: number; budget: number; count: number };
  forecast: JobForecast;
  jobDone: boolean;
};

const key = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Every cost row the job's Budget page adds up, with what it needs to place and type it. */
const COST_COLUMNS = "id, budget_line_id, category, cost_type, amount";

/** Budget vs committed vs actual vs drawn, per budget line, for one project. */
export async function loadBudget(supabase: DB, projectId: string): Promise<BudgetSummary> {
  const [{ data: lines }, { data: costs }, { data: draws }, { data: contracts }, { data: billedInv }, { data: project }] = await Promise.all([
    supabase
      .from("budget_lines")
      .select("id, name, category, sort, budgeted_cost, committed_cost, source, created_at, finished")
      .eq("project_id", projectId)
      .order("sort")
      .order("created_at"),
    supabase.from("cost_entries").select(COST_COLUMNS).eq("project_id", projectId),
    supabase.from("draws").select("id, status").eq("project_id", projectId),
    supabase.from("subcontracts").select("id, budget_line_id, amount").eq("project_id", projectId),
    supabase.from("sub_invoices").select("subcontract_id, amount, split").eq("project_id", projectId).in("status", ["approved", "paid"]),
    supabase.from("projects").select("status").eq("id", projectId).maybeSingle(),
  ]);
  const liveDraws = (draws ?? []).filter((d) => d.status === "submitted" || d.status === "funded").map((d) => d.id as string);
  const { data: drawLines } = liveDraws.length
    ? await supabase.from("draw_lines").select("budget_line_id, amount").in("draw_id", liveDraws)
    : { data: [] as { budget_line_id: string; amount: number }[] };
  return buildBudget({
    lines: (lines ?? []) as R[],
    costs: (costs ?? []) as R[],
    drawLines: (drawLines ?? []) as R[],
    contracts: (contracts ?? []) as R[],
    billedInvoices: (billedInv ?? []) as R[],
    jobDone: project?.status === "done",
  });
}

type R = Record<string, unknown>;

type Placeable = { budget_line_id?: unknown; category?: unknown; cost_type?: unknown };
type LineRef = { id: string | null; label: string; jobCost: boolean };

/**
 * Where each cost lands: the budget line it was filed on, else the line named
 * like its category, else a row of its own named after the category. A cost
 * only lands on a line on its own side: job cost or Not job cost. So a bill
 * moved to Not job cost leaves its line, and one moved back from an After
 * move-in category gets a job-cost row of its own.
 */
function placer(lines: LineRef[]) {
  const byId = new Map(lines.filter((l) => l.id).map((l) => [l.id as string, l]));
  const byName = { true: new Map<string, LineRef>(), false: new Map<string, LineRef>() };
  for (const l of lines) if (l.id && !byName[`${l.jobCost}`].has(key(l.label))) byName[`${l.jobCost}`].set(key(l.label), l);
  return (c: Placeable) => {
    const type = effectiveType({ category: c.category as string | null, cost_type: c.cost_type as string | null });
    const jobCost = type !== "not_job_cost";
    const viaId = c.budget_line_id ? byId.get(c.budget_line_id as string) : undefined;
    const line = (viaId && viaId.jobCost === jobCost ? viaId : undefined) ?? byName[`${jobCost}`].get(key(c.category as string | null));
    const label = line ? line.label : (c.category as string | null)?.trim() || "Uncategorized";
    return { type, jobCost, line: line ?? null, label, rowKey: line ? (line.id as string) : extraKey(jobCost, label) };
  };
}

const extraKey = (jobCost: boolean, label: string) => `${jobCost ? "x" : "n"}-${key(label)}`;

/**
 * The same numbers as loadBudget, from rows already loaded. The Claude
 * connector loads its rows with plain SQL and calls this, so both agree.
 * lines are budget_lines in display order; costs are cost_entries (with
 * category and cost_type); drawLines are draw_lines of submitted/funded draws;
 * billedInvoices are approved or paid sub_invoices, with their split by trade.
 */
export function buildBudget(input: { lines: R[]; costs: R[]; drawLines: R[]; contracts: R[]; billedInvoices: R[]; jobDone: boolean }): BudgetSummary {
  const { lines, costs, drawLines, contracts, jobDone } = input;
  // What's left to bill on each line's sub contracts.
  const billedOn = new Map<string, number>();
  for (const v of input.billedInvoices) billedOn.set(v.subcontract_id as string, (billedOn.get(v.subcontract_id as string) ?? 0) + Number(v.amount));
  const openOn = new Map<string, number>();
  let openNoLine = 0; // contracts typed in by hand without a budget line
  for (const c of contracts) {
    if (!c.budget_line_id) {
      openNoLine += Math.max(0, Number(c.amount) - (billedOn.get(c.id as string) ?? 0));
      continue;
    }
    const open = Math.max(0, Number(c.amount) - (billedOn.get(c.id as string) ?? 0));
    openOn.set(c.budget_line_id as string, (openOn.get(c.budget_line_id as string) ?? 0) + open);
  }

  const blank = (o: Partial<BudgetRow> & Pick<BudgetRow, "label" | "jobCost">): BudgetRow => ({
    id: null, category: o.label, sort: 9999, budget: 0, committed: 0, actual: 0, drawn: 0, remaining: 0, source: null,
    finished: false, openOnContracts: null, projected: 0, toCome: 0, basis: "spent", spentByType: {}, otherTrades: [], ...o,
  });
  const rows: BudgetRow[] = lines.map((l) => {
    const label = (l.category as string | null) || (l.name as string);
    return blank({
      id: l.id as string,
      label,
      category: l.category as string | null,
      sort: Number(l.sort),
      budget: Number(l.budgeted_cost),
      committed: Number(l.committed_cost),
      source: l.source as string,
      finished: Boolean(l.finished),
      openOnContracts: openOn.has(l.id as string) ? openOn.get(l.id as string)! : null,
      basis: "budget",
      jobCost: defaultType(label) !== "not_job_cost",
    });
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const place = placer(rows);

  const extra = new Map<string, BudgetRow>();
  let excludedCount = 0;
  // Cost rows made from a bill split by trade. They sit on the contract's budget line but can be another trade's.
  const fromSplit = new Set(input.billedInvoices.flatMap((v) => ((v.split as { cost_entry_id?: string }[] | null) ?? []).map((p) => p.cost_entry_id)));
  for (const c of costs) {
    const amount = Number(c.amount);
    const p = place(c);
    if (!p.jobCost) excludedCount += 1;
    const row = p.line ? byId.get(p.line.id)! : (extra.get(p.rowKey) ?? blank({ label: p.label, jobCost: p.jobCost }));
    row.actual += amount;
    row.spentByType[p.type] = (row.spentByType[p.type] ?? 0) + amount;
    if (!p.line) extra.set(p.rowKey, row);
    const trade = (c.category as string | null)?.trim();
    if (trade && fromSplit.has(c.id as string) && key(trade) !== key(row.label)) row.otherTrades.push({ label: trade, type: p.type, amount });
  }
  // Their bills land under "Uncategorized"; what's still to bill shows on its own row.
  if (openNoLine >= 0.01) {
    const label = "Sub contracts with no budget line";
    extra.set(extraKey(true, label), blank({ label, category: null, openOnContracts: round2(openNoLine), basis: "contract", jobCost: true }));
  }
  for (const d of drawLines) {
    const r = byId.get(d.budget_line_id as string);
    if (r) r.drawn += Number(d.amount);
  }

  const allRows = [...rows, ...[...extra.values()].sort((a, b) => b.actual - a.actual)];
  for (const r of allRows) {
    r.actual = round2(r.actual);
    r.drawn = round2(r.drawn);
    r.remaining = round2(r.budget - r.actual);
    for (const t of Object.keys(r.spentByType) as CostType[]) r.spentByType[t] = round2(r.spentByType[t]!);
    Object.assign(r, projectLine({ ...r, finished: r.finished || jobDone }));
  }
  const counted = allRows.filter((r) => r.jobCost);
  const notCounted = allRows.filter((r) => !r.jobCost);
  const sum = (list: BudgetRow[], k: "budget" | "committed" | "actual" | "drawn" | "remaining" | "projected" | "toCome") =>
    round2(list.reduce((s, r) => s + r[k], 0));

  const byType = JOB_COST_TYPES.map((type) => ({
    type,
    budget: round2(counted.filter((r) => defaultType(r.label) === type).reduce((s, r) => s + r.budget, 0)),
    spent: round2(counted.reduce((s, r) => s + (r.spentByType[type] ?? 0), 0)),
  }));
  return {
    rows: counted,
    notJobCostRows: notCounted,
    allRows,
    totals: {
      budget: sum(counted, "budget"),
      committed: sum(counted, "committed"),
      actual: sum(counted, "actual"),
      drawn: sum(allRows, "drawn"),
      remaining: sum(counted, "remaining"),
      projected: sum(counted, "projected"),
      toCome: sum(counted, "toCome"),
    },
    byType,
    excluded: { actual: sum(notCounted, "actual"), budget: sum(notCounted, "budget"), count: excludedCount },
    forecast: jobForecast(counted),
    jobDone,
  };
}

/**
 * One budget row's dollars by trade and cost type, for comparing trades across
 * jobs: parts of split bills go to their own trade, the rest stays the row's.
 * The parts add up to `amount`.
 */
export function tradePortions(r: BudgetRow, amount: number): { label: string; type: CostType; amount: number }[] {
  const moved = round2(r.otherTrades.reduce((s, p) => s + p.amount, 0));
  const spentByType = { ...r.spentByType };
  for (const p of r.otherTrades) spentByType[p.type] = round2((spentByType[p.type] ?? 0) - p.amount);
  const own = rowPortions({ label: r.label, actual: round2(r.actual - moved), spentByType }, round2(amount - moved));
  return [...own.map((p) => ({ label: r.label, ...p })), ...r.otherTrades];
}

/** Key of the row a cost lands on: the line id, or "x-<category>" ("n-" for Not job cost) for costs outside the budget. */
export const rowKey = (r: Pick<BudgetRow, "id" | "label" | "jobCost">) => r.id ?? extraKey(r.jobCost, r.label);

/**
 * Group costs under the budget rows they add up to, using the same matching
 * as loadBudget, so each row can show the bills behind its "Spent" number.
 * Pass allRows so Not job cost costs find their rows too.
 */
export function costsByRow<C extends { budget_line_id?: string | null; category: string | null; cost_type?: string | null }>(
  rows: BudgetRow[],
  costs: C[],
): Map<string, C[]> {
  const place = placer(rows);
  const out = new Map<string, C[]>();
  for (const c of costs) {
    const k = place(c).rowKey;
    const list = out.get(k);
    if (list) list.push(c);
    else out.set(k, [c]);
  }
  return out;
}
