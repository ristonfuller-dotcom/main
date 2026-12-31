"use server";

// Orders under "Order ahead" on a job's Schedule page. Each returns a message
// instead of redirecting, so the screen stays where it is.
import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

type Result = { error?: string };
const GONE = "That order is no longer here. Refresh the page.";

function finish(projectId: string, error?: { message: string } | null, missing = false): Result {
  for (const p of [`/projects/${projectId}/schedule`, `/projects/${projectId}/todos`, `/projects/${projectId}`, "/list", "/today"]) revalidatePath(p);
  return error ? { error: error.message } : missing ? { error: GONE } : {};
}

export type OrderInput = { item: string; weeks: string; taskId: string; subId: string };

/** Add an order, or change one when `id` is given. */
export async function saveOrder(projectId: string, id: string | null, input: OrderInput): Promise<Result> {
  await requireStaff();
  const item = String(input.item ?? "").trim().slice(0, 200);
  const weeks = Number(input.weeks);
  if (!item) return { error: "What needs ordering?" };
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 104) return { error: "Weeks to arrive is a whole number from 1 to 104." };
  if (!input.taskId) return { error: "Pick the task that needs it." };
  const fields = { order_item: item, lead_weeks: weeks, needed_for_task_id: input.taskId, order_sub_id: input.subId || null };
  const supabase = await createClient();
  if (!id) {
    // The database writes the real name and date.
    const { error } = await supabase.from("todos").insert({ ...fields, project_id: projectId, kind: "todo", title: item });
    return finish(projectId, error);
  }
  const { data, error } = await supabase.from("todos").update(fields).eq("id", id).eq("project_id", projectId).select("id");
  return finish(projectId, error, !data?.length);
}

export async function setOrdered(projectId: string, id: string, ordered: boolean): Promise<Result> {
  const me = await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("todos")
    .update({ done_at: ordered ? new Date().toISOString() : null, done_by_name: ordered ? me.full_name || me.email : null })
    .eq("id", id)
    .eq("project_id", projectId)
    .select("id");
  return finish(projectId, error, !data?.length);
}

export async function removeOrder(projectId: string, id: string): Promise<Result> {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").delete().eq("id", id).eq("project_id", projectId);
  return finish(projectId, error);
}
