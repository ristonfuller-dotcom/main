import type { createClient } from "./supabase/server";
import { loadBudget } from "./budget";
import { rowAmount, summarizeJob, type JobSummary } from "./cost-history";
import { rowPortions } from "./cost-groups";

type DB = Awaited<ReturnType<typeof createClient>>;

export type HistoryOptions = {
  /** For jobs still building, count the budget where it is higher than what was spent. */
  expected: boolean;
  /** Only these building types (empty = all). */
  types?: string[];
  /** Job ids left out by the person. */
  leaveOut?: string[];
};

/** Every job with costs, summarized for the cost history report. Lost jobs are left out. */
export async function loadHistory(supabase: DB, opts: HistoryOptions): Promise<{ all: JobSummary[]; shown: JobSummary[] }> {
  const { data: projects } = await supabase
    .from("projects")
    .select("id, name, number, status, square_feet, units, project_type")
    .neq("status", "lost")
    .order("number");
  const all = (
    await Promise.all(
      (projects ?? []).map(async (p) => {
        const budget = await loadBudget(supabase, p.id as string);
        return summarizeJob({
          id: p.id as string,
          name: p.name as string,
          status: p.status as string,
          buildingType: (p.project_type as string | null) ?? null,
          squareFeet: p.square_feet ? Number(p.square_feet) : null,
          units: p.units ? Number(p.units) : null,
          // Each row split by cost type, so costs moved to another type count there.
          rows: budget.rows.flatMap((r) =>
            rowPortions(r, rowAmount(r, p.status as string, opts.expected)).map((x) => ({ label: r.label, type: x.type, amount: x.amount })),
          ),
          notJobCost: budget.excluded.actual,
        });
      }),
    )
  ).filter((j) => j.buildCost !== 0);
  const types = new Set(opts.types ?? []);
  const out = new Set(opts.leaveOut ?? []);
  const shown = all.filter((j) => (!types.size || types.has(j.buildingType)) && !out.has(j.id));
  return { all, shown };
}
