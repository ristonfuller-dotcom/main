import "server-only";
import type { createClient } from "./supabase/server";
import { loadHistory } from "./cost-history-load";
import { canPrice, factsForJob, type Facts, type PastBuilding } from "./ballpark";

type DB = Awaited<ReturnType<typeof createClient>>;
type Row = { id: string; name: string; project_id: string | null; facts: Facts | null };
type Job = { id: string; name: string; status: string; address: string | null; project_type: string | null; square_feet: number | null; units: number | null };

export type Building = { id: string; name: string; projectId: string | null; facts: Facts };

/** Every saved building, every job, and the past jobs a ballpark can be scaled from (with their answers). */
export async function loadBallpark(supabase: DB): Promise<{ buildings: Building[]; jobs: Job[]; past: PastBuilding[] }> {
  const [saved, projects, { all }] = await Promise.all([
    supabase.from("building_facts").select("id, name, project_id, facts").order("created_at", { ascending: false }),
    supabase.from("projects").select("id, name, status, address, project_type, square_feet, units").neq("status", "lost").order("number", { ascending: false }),
    loadHistory(supabase, { expected: true }),
  ]);
  // Without these the page would show a wrong number, so stop instead.
  const failed = saved.error ?? projects.error;
  if (failed) throw new Error(failed.message);
  const jobs = (projects.data ?? []) as Job[];
  const rows = (saved.data ?? []) as Row[];
  const buildings = rows.map((r) => {
    const job = r.project_id ? jobs.find((j) => j.id === r.project_id) : null;
    return {
      id: r.id,
      name: job?.name ?? r.name,
      projectId: r.project_id,
      facts: job ? factsForJob(r.facts ?? {}, job) : (r.facts ?? {}),
    };
  });
  const past = all.filter(canPrice).map((summary) => {
    const job = jobs.find((j) => j.id === summary.id);
    const own = buildings.find((b) => b.projectId === summary.id);
    return { job: summary, facts: own?.facts ?? factsForJob({}, job ?? {}) };
  });
  return { buildings, jobs, past };
}
