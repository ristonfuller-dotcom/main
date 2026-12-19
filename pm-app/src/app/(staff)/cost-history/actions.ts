"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, safePath, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

/** Set a job's building type, square feet and units right from the cost history page. */
export async function saveJobFacts(fd: FormData) {
  await requireStaff();
  const id = text(fd, "project_id");
  const back = safePath(text(fd, "back"), "/cost-history");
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
  revalidatePath("/cost-history");
  revalidatePath(`/projects/${id}`);
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}${error ? `error=${encodeURIComponent(error.message)}` : "saved=1"}#facts`);
}
