import "server-only";
import type { createClient } from "./supabase/server";
import { loadHistory } from "./cost-history-load";
import type { JobSummary } from "./cost-history";
import type { PastPackage } from "./plan-history";

type DB = Awaited<ReturnType<typeof createClient>>;

/** What every other job cost by trade. A job still building counts its budget where that's higher than what's spent. */
export async function loadPastCosts(supabase: DB, projectId: string): Promise<JobSummary[]> {
  return (await loadHistory(supabase, { expected: true, leaveOut: [projectId] })).shown;
}

/** Bid packages that went out on other jobs, with their checklists (alternates left out). */
export async function loadPastPackages(supabase: DB, projectId: string): Promise<PastPackage[]> {
  const [{ data: scopes }, { data: projects }] = await Promise.all([
    supabase.from("scopes").select("id, title, trade, project_id").neq("project_id", projectId).neq("status", "draft").order("created_at", { ascending: false }).limit(300),
    supabase.from("projects").select("id, name").neq("id", projectId),
  ]);
  if (!scopes?.length) return [];
  const { data: items } = await supabase.from("scope_items").select("scope_id, label").in("scope_id", scopes.map((s) => s.id as string)).eq("is_alternate", false).order("sort");
  const job = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const labels = new Map<string, string[]>();
  for (const i of items ?? []) labels.set(i.scope_id as string, [...(labels.get(i.scope_id as string) ?? []), i.label as string]);
  return scopes.map((s) => ({ trade: (s.trade as string | null) ?? null, title: s.title as string, job: job.get(s.project_id as string) ?? "Another job", labels: labels.get(s.id as string) ?? [] }));
}
