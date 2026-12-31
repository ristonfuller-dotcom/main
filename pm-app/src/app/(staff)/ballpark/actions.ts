"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { readFacts } from "@/lib/ballpark";
import { text } from "@/lib/form";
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
    return { error: /duplicate|unique/i.test(error.message) ? "That job already has its questions answered. Open it from the Ballpark page to change them." : error.message };
  }
  if (!data) return { error: "This building was deleted. Go back to the Ballpark page and add it again." };

  if (projectId) {
    // The job's own type, size and units are what every other page reads. A blank answer never clears them.
    const job: Record<string, unknown> = { square_feet: facts.square_feet };
    if (facts.building_type) job.project_type = facts.building_type;
    if (facts.units) job.units = Math.round(Number(facts.units));
    const { error: jobError } = await supabase.from("projects").update(job).eq("id", projectId);
    if (jobError) return { error: `The answers are saved, but the job's square feet could not be: ${jobError.message}` };
    revalidatePath(`/projects/${projectId}`);
  }
  revalidatePath("/ballpark");
  redirect(`/ballpark/${data.id}?saved=1`);
}

export async function deleteBuilding(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  if (!id) redirect("/ballpark");
  const supabase = await createClient();
  const { error } = await supabase.from("building_facts").delete().eq("id", id);
  revalidatePath("/ballpark");
  redirect(error ? `/ballpark/${id}?error=${encodeURIComponent(error.message)}` : "/ballpark?deleted=1");
}
