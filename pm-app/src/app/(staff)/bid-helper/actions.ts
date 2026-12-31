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
      from_quickbooks: fd.get("from_quickbooks") !== "no", // keeps it out of the AI tools
      sort: i,
    })),
  );
  if (lineError) back(lineError.message);
  redirect(`/projects/${(project as { id: string }).id}/budget`);
}

export type WriteUpState = { text?: string; error?: string };

/** Ask Claude for a plain-English write-up of the bid helper's numbers. */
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
