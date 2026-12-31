import "server-only";
import type { createClient } from "./supabase/server";
import { loadHistory } from "./cost-history-load";
import { canPrice, countertopSpend, factsForJob, type CounterQuote, type Facts, type PastBuilding } from "./ballpark";

type DB = Awaited<ReturnType<typeof createClient>>;
type Row = { id: string; name: string; project_id: string | null; facts: Facts | null };
type Job = { id: string; name: string; status: string; project_type: string | null; square_feet: number | null; units: number | null };

export type Building = { id: string; name: string; projectId: string | null; facts: Facts };

/** Every saved building, every job, the past jobs a ballpark can be scaled from (with their answers), and the countertop quote. */
export async function loadBallpark(supabase: DB): Promise<{ buildings: Building[]; jobs: Job[]; past: PastBuilding[]; quote: CounterQuote | null }> {
  const [saved, projects, { all }, quoted] = await Promise.all([
    supabase.from("building_facts").select("id, name, project_id, facts").order("created_at", { ascending: false }),
    supabase.from("projects").select("id, name, status, project_type, square_feet, units").neq("status", "lost").order("number", { ascending: false }),
    loadHistory(supabase, { expected: true }),
    supabase.from("ballpark_quotes").select("supplier, quoted_on, material, kitchen_price, kitchen_sf, sink_price").eq("item", "countertops").maybeSingle(),
  ]);
  // Without these the page would show a wrong number, so stop instead.
  const failed = saved.error ?? projects.error ?? quoted.error;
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
  const q = quoted.data;
  const quote: CounterQuote | null = q && {
    supplier: q.supplier as string,
    quotedOn: q.quoted_on as string | null,
    material: q.material as string | null,
    kitchenPrice: Number(q.kitchen_price),
    kitchenSf: Number(q.kitchen_sf),
    sinkPrice: Number(q.sink_price),
  };
  const past = await Promise.all(
    all.filter(canPrice).map(async (summary) => {
      const job = jobs.find((j) => j.id === summary.id);
      const own = buildings.find((b) => b.projectId === summary.id);
      const facts = own?.facts ?? factsForJob({}, job ?? {});
      if (!quote || summary.status !== "done") return { job: summary, facts };
      const { data, error } = await supabase.from("cost_entries").select("category, cost_type, description, amount").eq("project_id", summary.id);
      if (error) throw new Error(error.message);
      return { job: summary, facts, countertops: countertopSpend((data ?? []) as Parameters<typeof countertopSpend>[0]) };
    }),
  );
  return { buildings, jobs, past, quote };
}
