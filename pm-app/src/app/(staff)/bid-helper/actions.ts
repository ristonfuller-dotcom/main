"use server";

import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

/** Start a new job whose budget is the bid helper's suggestion. */
export async function createProjectFromBid(fd: FormData) {
  await requireStaff();
  const name = text(fd, "name");
  const back = (msg: string): never => redirect(`/bid-helper?${String(fd.get("query") ?? "")}&error=${encodeURIComponent(msg)}`);
  if (!name) back("Give the new job a name.");
  let lines: { category: string; amount: number }[] = [];
  try {
    lines = JSON.parse(String(fd.get("lines") ?? "[]"));
  } catch {
    back("The suggestion could not be read. Try again.");
  }
  if (!lines.length) back("There is nothing to put in the budget yet.");

  const supabase = await createClient();
  const sf = num(fd, "square_feet");
  const units = num(fd, "units");
  const { data: project, error } = await supabase
    .from("projects")
    .insert({
      name,
      status: "bidding",
      square_feet: sf > 0 ? sf : null,
      units: units > 0 ? Math.round(units) : null,
      project_type: text(fd, "project_type"),
    })
    .select("id")
    .single();
  if (error || !project) back(error?.message ?? "Could not create the job.");

  const { error: lineError } = await supabase.from("budget_lines").insert(
    lines.map((l, i) => ({
      project_id: (project as { id: string }).id,
      name: l.category,
      category: l.category,
      budgeted_cost: l.amount,
      price: l.amount,
      source: "manual",
      sort: i,
    })),
  );
  if (lineError) back(lineError.message);
  redirect(`/projects/${(project as { id: string }).id}/budget`);
}
