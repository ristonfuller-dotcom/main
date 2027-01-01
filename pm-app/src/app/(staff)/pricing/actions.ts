"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { QUESTIONS, readFacts } from "@/lib/ballpark";
import { num, safePath, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

export type SaveState = { error?: string };

/** Save the questionnaire, new or changed. Errors come back to the form, so nothing typed is lost. */
export async function saveBuilding(_prev: SaveState, fd: FormData): Promise<SaveState> {
  await requireStaff();
  const id = text(fd, "id");
  const projectId = text(fd, "project_id");
  const { facts, problems } = readFacts((k) => fd.get(k));
  const supabase = await createClient();

  let name = text(fd, "name");
  if (projectId) {
    const { data: job } = await supabase.from("projects").select("name").eq("id", projectId).maybeSingle();
    if (!job) return { error: "That job is no longer there. Pick another one." };
    name = job.name as string;
  }
  if (!name) problems.unshift("Give the building a name, or pick one of your jobs.");
  if (problems.length) return { error: problems.join(" ") };

  const row = { name: name!.slice(0, 120), project_id: projectId, facts, updated_at: new Date().toISOString() };
  const { data, error } = id
    ? await supabase.from("building_facts").update(row).eq("id", id).select("id").maybeSingle()
    : await supabase.from("building_facts").insert(row).select("id").single();
  if (error) {
    return { error: /duplicate|unique/i.test(error.message) ? "That job already has its questions answered. Open it from the Pricing page to change them." : error.message };
  }
  if (!data) return { error: "This building was deleted. Go back to the Pricing page and add it again." };

  if (projectId) {
    // The job's own type, size and units are what every other page reads. A blank answer never clears them.
    const job: Record<string, unknown> = { square_feet: facts.square_feet };
    if (facts.building_type) job.project_type = facts.building_type;
    if (facts.units) job.units = Math.round(Number(facts.units));
    const { error: jobError } = await supabase.from("projects").update(job).eq("id", projectId);
    if (jobError) return { error: `The answers are saved, but the job's square feet could not be: ${jobError.message}` };
    revalidatePath(`/projects/${projectId}`);
  }
  revalidatePath("/pricing");
  redirect(`/pricing/${data.id}?saved=1`);
}

export async function deleteBuilding(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  if (!id) redirect("/pricing");
  const supabase = await createClient();
  const { error } = await supabase.from("building_facts").delete().eq("id", id);
  revalidatePath("/pricing");
  redirect(error ? `/pricing/${id}?error=${encodeURIComponent(error.message)}` : "/pricing?deleted=1");
}

/** Save the countertop supplier's quote that ballparks use. */
export async function saveCounterQuote(fd: FormData) {
  await requireStaff();
  const amount = (key: string) => {
    const raw = (text(fd, key) ?? "").replace(/[$,\s]/g, "");
    return /^\d*\.?\d*$/.test(raw) && raw !== "." ? Number(raw) : NaN;
  };
  const supplier = text(fd, "supplier");
  const sf_price = amount("sf_price");
  const kitchen_sf = amount("kitchen_sf");
  const sink_price = amount("sink_price");
  const material = text(fd, "material");
  const known = QUESTIONS.some((q) => q.key === "counter_top" && q.kind === "choice" && q.options.includes(material ?? ""));
  let problem = "";
  if (!supplier) problem = "Say who the quote is from.";
  else if (!(sf_price > 0) || !(kitchen_sf > 0)) problem = "The price per square foot and the square feet both need a number above 0.";
  else if (!(sink_price >= 0)) problem = "The sink cutout needs a number, or leave it blank.";
  if (!problem) {
    const row = {
      item: "countertops",
      supplier: supplier!.slice(0, 120),
      quoted_on: text(fd, "quoted_on"),
      material: known ? material : null,
      sf_price,
      kitchen_sf,
      sink_price,
      updated_at: new Date().toISOString(),
    };
    const { error } = await (await createClient()).from("ballpark_quotes").upsert(row, { onConflict: "item" });
    if (error) problem = error.message;
  }
  revalidatePath("/pricing");
  redirect(problem ? `/pricing?error=${encodeURIComponent(problem)}` : "/pricing?quote=1");
}

/** Set a job's building type, square feet and units right from the Pricing page. */
export async function saveJobFacts(fd: FormData) {
  await requireStaff();
  const id = text(fd, "project_id");
  const back = safePath(text(fd, "back"), "/pricing");
  if (!id) redirect(back);
  const supabase = await createClient();
  const sf = num(fd, "square_feet");
  const units = num(fd, "units");
  const { error } = await supabase
    .from("projects")
    .update({
      project_type: text(fd, "project_type"),
      square_feet: sf > 0 ? sf : null,
      units: units > 0 ? Math.round(units) : null,
    })
    .eq("id", id);
  revalidatePath("/pricing");
  revalidatePath(`/projects/${id}`);
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}${error ? `error=${encodeURIComponent(error.message)}` : "saved=1"}#past`);
}

/** Start a job whose budget is a building's ballpark, one line per trade. */
export async function startJob(fd: FormData) {
  await requireStaff();
  const id = text(fd, "building_id")!;
  const back = (msg: string): never => redirect(`/pricing/${id}?${String(fd.get("query") ?? "")}&error=${encodeURIComponent(msg)}`);
  const name = text(fd, "name");
  if (!name) back("Give the new job a name.");
  let lines: { category: string; amount: number }[] = [];
  try {
    lines = JSON.parse(String(fd.get("lines") ?? "[]"));
  } catch {
    back("The ballpark could not be read. Try again.");
  }
  if (!lines.length) back("There is nothing to put in the budget yet.");

  const supabase = await createClient();
  const { data: building } = await supabase.from("building_facts").select("id, project_id, facts").eq("id", id).maybeSingle();
  if (!building) redirect(`/pricing?error=${encodeURIComponent("That building was deleted.")}`);
  if (building!.project_id) back("This building already has a job.");
  const facts = (building!.facts ?? {}) as Record<string, string | number | undefined>;
  const { data: project, error } = await supabase
    .from("projects")
    .insert({
      name,
      status: "bidding",
      square_feet: Number(facts.square_feet) > 0 ? Number(facts.square_feet) : null,
      units: Number(facts.units) > 0 ? Math.round(Number(facts.units)) : null,
      project_type: facts.building_type ?? null,
    })
    .select("id")
    .single();
  if (error || !project) back(error?.message ?? "Could not create the job.");
  const projectId = (project as { id: string }).id;

  const { error: lineError } = await supabase.from("budget_lines").insert(
    lines.map((l, i) => ({
      project_id: projectId,
      name: l.category,
      category: l.category,
      budgeted_cost: l.amount,
      price: l.amount,
      source: "manual",
      from_quickbooks: fd.get("from_quickbooks") !== "no", // keeps it out of the AI tools
      sort: i,
    })),
  );
  if (lineError) back(lineError.message);
  // The answers stay with the job, so nobody fills them in again.
  await supabase.from("building_facts").update({ project_id: projectId, updated_at: new Date().toISOString() }).eq("id", id);
  redirect(`/projects/${projectId}/budget`);
}

export type WriteUpState = { text?: string; error?: string };

/** Ask Claude for a plain-English write-up of a ballpark. */
export async function aiWriteUp(_prev: WriteUpState, fd: FormData): Promise<WriteUpState> {
  await requireStaff();
  const { aiEnabled, writeUpBid } = await import("@/lib/ai-writeup");
  if (!aiEnabled()) return { error: "The AI write-up is off. It turns on once an ANTHROPIC_API_KEY is added." };
  try {
    const input = JSON.parse(String(fd.get("input") ?? "{}"));
    input.notes = (text(fd, "notes") ?? "").slice(0, 4000);
    return { text: await writeUpBid(input) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
