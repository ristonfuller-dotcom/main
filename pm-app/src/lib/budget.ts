import type { createClient } from "./supabase/server";
import { round2 } from "./estimate-math";
import { jobForecast, projectLine, type JobForecast, type ProjectBasis } from "./forecast";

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
};

export type BudgetSummary = {
  rows: BudgetRow[];
  totals: Pick<BudgetRow, "budget" | "committed" | "actual" | "drawn" | "remaining" | "projected" | "toCome">;
  forecast: JobForecast;
  jobDone: boolean;
};

const key = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Budget vs committed vs actual vs drawn, per budget line, for one project. */
export async function loadBudget(supabase: DB, projectId: string): Promise<BudgetSummary> {
  const [{ data: lines }, { data: costs }, { data: draws }, { data: contracts }, { data: billedInv }, { data: project }] = await Promise.all([
    supabase
      .from("budget_lines")
      .select("id, name, category, sort, budgeted_cost, committed_cost, source, created_at, finished")
      .eq("project_id", projectId)
      .order("sort")
      .order("created_at"),
    supabase.from("cost_entries").select("budget_line_id, category, amount").eq("project_id", projectId),
    supabase.from("draws").select("id, status").eq("project_id", projectId),
    supabase.from("subcontracts").select("id, budget_line_id, amount").eq("project_id", projectId),
    supabase.from("sub_invoices").select("subcontract_id, amount").eq("project_id", projectId).in("status", ["approved", "paid"]),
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

/**
 * The same numbers as loadBudget, from rows already loaded. The Claude
 * connector loads its rows with plain SQL and calls this, so both agree.
 * lines are budget_lines in display order; costs are cost_entries; drawLines
 * are draw_lines of submitted/funded draws; billedInvoices are approved or
 * paid sub_invoices.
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

  const rows: BudgetRow[] = lines.map((l) => ({
    id: l.id as string,
    label: (l.category as string | null) || (l.name as string),
    category: l.category as string | null,
    sort: Number(l.sort),
    budget: Number(l.budgeted_cost),
    committed: Number(l.committed_cost),
    actual: 0,
    drawn: 0,
    remaining: 0,
    source: l.source as string,
    finished: Boolean(l.finished),
    openOnContracts: openOn.has(l.id as string) ? openOn.get(l.id as string)! : null,
    projected: 0,
    toCome: 0,
    basis: "budget",
  }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byName = new Map<string, BudgetRow>();
  for (const r of rows) if (!byName.has(key(r.label))) byName.set(key(r.label), r);

  const extra = new Map<string, BudgetRow>();
  for (const c of costs) {
    const amount = Number(c.amount);
    const target: BudgetRow | undefined =
      (c.budget_line_id ? byId.get(c.budget_line_id as string) : undefined) ?? byName.get(key(c.category as string | null));
    if (target) {
      target.actual += amount;
      continue;
    }
    const label = (c.category as string | null)?.trim() || "Uncategorized";
    const row =
      extra.get(key(label)) ??
      ({ id: null, label, category: label, sort: 9999, budget: 0, committed: 0, actual: 0, drawn: 0, remaining: 0, source: null, finished: false, openOnContracts: null, projected: 0, toCome: 0, basis: "spent" } as BudgetRow);
    row.actual += amount;
    extra.set(key(label), row);
  }
  // Their bills land under "Uncategorized"; what's still to bill shows on its own row.
  if (openNoLine >= 0.01) {
    const label = "Sub contracts with no budget line";
    extra.set(key(label), {
      id: null, label, category: null, sort: 9999, budget: 0, committed: 0, actual: 0, drawn: 0, remaining: 0, source: null,
      finished: false, openOnContracts: round2(openNoLine), projected: 0, toCome: 0, basis: "contract",
    });
  }
  for (const d of drawLines) {
    const r = byId.get(d.budget_line_id as string);
    if (r) r.drawn += Number(d.amount);
  }

  const all = [...rows, ...[...extra.values()].sort((a, b) => b.actual - a.actual)];
  for (const r of all) {
    r.actual = round2(r.actual);
    r.drawn = round2(r.drawn);
    r.remaining = round2(r.budget - r.actual);
    Object.assign(r, projectLine({ ...r, finished: r.finished || jobDone }));
  }
  const sum = (k: "budget" | "committed" | "actual" | "drawn" | "remaining" | "projected" | "toCome") =>
    round2(all.reduce((s, r) => s + r[k], 0));
  return {
    rows: all,
    totals: {
      budget: sum("budget"),
      committed: sum("committed"),
      actual: sum("actual"),
      drawn: sum("drawn"),
      remaining: sum("remaining"),
      projected: sum("projected"),
      toCome: sum("toCome"),
    },
    forecast: jobForecast(all),
    jobDone,
  };
}

/** Key of the budget row a cost lands on: the line id, or "x-<category>" for costs outside the budget. */
export const rowKey = (r: Pick<BudgetRow, "id" | "label">) => r.id ?? `x-${key(r.label)}`;

/**
 * Group costs under the budget rows they add up to, using the same matching
 * as loadBudget, so each row can show the bills behind its "Spent" number.
 */
export function costsByRow<C extends { budget_line_id?: string | null; category: string | null }>(
  rows: BudgetRow[],
  costs: C[],
): Map<string, C[]> {
  const ids = new Set(rows.filter((r) => r.id).map((r) => r.id as string));
  const byName = new Map<string, string>();
  for (const r of rows) if (r.id && !byName.has(key(r.label))) byName.set(key(r.label), r.id);
  const out = new Map<string, C[]>();
  for (const c of costs) {
    const k =
      (c.budget_line_id && ids.has(c.budget_line_id) ? c.budget_line_id : null) ??
      byName.get(key(c.category)) ??
      `x-${key(c.category?.trim() || "Uncategorized")}`;
    const list = out.get(k);
    if (list) list.push(c);
    else out.set(k, [c]);
  }
  return out;
}
