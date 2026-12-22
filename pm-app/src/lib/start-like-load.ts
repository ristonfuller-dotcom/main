import "server-only";
import type { createClient } from "./supabase/server";
import { loadBudget } from "./budget";
import { planSchedule, scaleBudget, type NewBudgetLine, type NewTask, type PastTask } from "./start-like";
import { JOB_COST_TYPES, parseCostTypes, type CostType } from "./cost-groups";

type DB = Awaited<ReturnType<typeof createClient>>;

export type StartLikeInput = {
  from: string;
  squareFeet: number | null;
  start: string | null;
  schedule: boolean;
  groups: CostType[];
};

export type StartLikePlan = {
  source: { id: string; name: string; status: string; square_feet: number | null; units: number | null; project_type: string | null };
  packages: { title: string; trade: string | null; items: number; invited: number }[];
  tasks: NewTask[];
  budget: { lines: NewBudgetLine[]; factor: number; scaled: boolean };
};

/** The job-cost types picked, from keys or names (names used before December 2026 too). */
export const pickGroups = (raw: string[]): CostType[] => {
  const picked = new Set(raw.flatMap((r) => parseCostTypes(r) ?? []));
  return JOB_COST_TYPES.filter((t) => picked.has(t));
};

/** Everything a new job would copy from a past job, worked out but not saved. */
export async function planStartLike(supabase: DB, input: StartLikeInput): Promise<StartLikePlan | null> {
  const { data: src } = await supabase
    .from("projects")
    .select("id, name, status, square_feet, units, project_type")
    .eq("id", input.from)
    .maybeSingle();
  if (!src) return null;
  const [{ data: scopes }, { data: tasks }, budget] = await Promise.all([
    supabase.from("scopes").select("id, title, trade").eq("project_id", input.from).order("created_at"),
    input.schedule
      ? supabase
          .from("schedule_tasks")
          .select("id, name, start_date, end_date, actual_start, actual_finish, planned_days, after_task_id, sub_id, sort")
          .eq("project_id", input.from)
          .order("sort")
      : Promise.resolve({ data: [] as PastTask[] }),
    loadBudget(supabase, input.from),
  ]);
  const scopeIds = (scopes ?? []).map((s) => s.id as string);
  const [{ data: items }, { data: invites }] = scopeIds.length
    ? await Promise.all([
        supabase.from("scope_items").select("scope_id").in("scope_id", scopeIds),
        supabase.from("scope_invites").select("scope_id").in("scope_id", scopeIds),
      ])
    : [{ data: [] }, { data: [] }];
  const count = (rows: { scope_id: unknown }[] | null, id: string) => (rows ?? []).filter((r) => r.scope_id === id).length;

  return {
    source: {
      id: src.id as string,
      name: src.name as string,
      status: src.status as string,
      square_feet: src.square_feet ? Number(src.square_feet) : null,
      units: src.units ? Number(src.units) : null,
      project_type: (src.project_type as string | null) ?? null,
    },
    packages: (scopes ?? []).map((s) => ({
      title: s.title as string,
      trade: (s.trade as string | null) ?? null,
      items: count(items, s.id as string),
      invited: count(invites, s.id as string),
    })),
    tasks: planSchedule(
      ((tasks ?? []) as PastTask[]).map((t) => ({ ...t, sort: Number(t.sort ?? 0), planned_days: t.planned_days ? Number(t.planned_days) : null })),
      input.start,
    ),
    budget: scaleBudget(
      budget.rows.map((r) => ({ label: r.label, category: r.category, budget: r.budget, actual: r.actual, spentByType: r.spentByType })),
      {
        finished: src.status === "done",
        pastSf: src.square_feet ? Number(src.square_feet) : null,
        newSf: input.squareFeet,
        groups: input.groups,
      },
    ),
  };
}
