"use server";

// Changes made on the full to-do list. Each returns a message instead of
// redirecting, so the screen stays where it is. The subtask rules themselves
// (same job, main task last) are in the database: 20261275000000_subtasks.sql.
import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { guessJob } from "@/lib/guess-job";

type Result = { error?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const GONE = "That item is no longer on the list. Refresh the page.";

function finish(error?: { message: string } | null, missing = false): Result {
  revalidatePath("/list");
  revalidatePath("/today");
  return error ? { error: error.message } : missing ? { error: GONE } : {};
}

/** One item per line, on a job or under a main task. */
export async function addItems(input: { text: string; projectId?: string | null; parentId?: string | null; day?: string | null; subId?: string | null }): Promise<Result> {
  await requireStaff();
  const lines = String(input.text ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 100);
  if (!lines.length) return { error: "Type something to add." };
  const supabase = await createClient();
  const parent = input.parentId || null;
  const sub = (!parent && input.subId) || null;
  if (sub && !input.projectId) return { error: "Pick the job, so the sub knows which one it's for." };
  const day = input.day && DAY.test(input.day) ? input.day : null;
  // No job picked: if the text names one job ("Bills for hyer"), put it on that job, like the Today page.
  const guess = !parent && !input.projectId;
  const { data: jobs } = guess ? await supabase.from("projects").select("id, name, status") : { data: [] };
  const open = ((jobs ?? []) as { id: string; name: string; status: string }[]).filter((j) => j.status !== "done" && j.status !== "lost");
  // A moment apart, so they stay in the order they were typed.
  const now = Date.now();
  const { error } = await supabase.from("todos").insert(
    lines.map((title, i) => ({
      created_at: new Date(now + i).toISOString(),
      title: title.slice(0, 500),
      kind: "todo",
      parent_id: parent,
      project_id: parent ? null : input.projectId || guessJob(title, open)?.id || null,
      assigned_sub_id: sub,
      // A sub gets a due date. Our own items get the day we plan to do them.
      ...(sub ? { due_date: day } : { planned_for: day }),
    })),
  );
  return finish(error);
}

export async function setItemDone(id: string, done: boolean): Promise<Result> {
  const me = await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("todos")
    .update({ done_at: done ? new Date().toISOString() : null, done_by_name: done ? me.full_name || me.email : null })
    .eq("id", id)
    .select("id");
  return finish(error, !data?.length);
}

/** Mark a "Waiting on" item done or not done, from its line on the list. */
export async function setWaitingItemDone(id: string, done: boolean): Promise<Result> {
  const me = await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("waiting_items")
    .update({ done_at: done ? new Date().toISOString() : null, done_by_name: done ? me.full_name || me.email : null })
    .eq("id", id)
    .select("id");
  return finish(error, !data?.length);
}

export type ItemChange = { title?: string; notes?: string; planned_for?: string; due_date?: string; project_id?: string; parent_id?: string };

/** Save only what was changed. "" clears a date, notes, the job or the main task. */
export async function saveItem(id: string, change: ItemChange): Promise<Result> {
  await requireStaff();
  const row: Record<string, string | null> = {};
  if (change.title !== undefined) {
    const title = change.title.trim().slice(0, 500);
    if (!title) return { error: "The item needs a name." };
    row.title = title;
  }
  if (change.notes !== undefined) row.notes = change.notes.trim().slice(0, 5000) || null;
  for (const k of ["planned_for", "due_date"] as const) {
    const v = change[k];
    if (v === undefined) continue;
    if (v && !DAY.test(v)) return { error: "Pick a date." };
    row[k] = v || null;
  }
  if (change.parent_id !== undefined) row.parent_id = change.parent_id || null;
  // Under a main task the job is the main task's.
  if (change.project_id !== undefined && !row.parent_id) row.project_id = change.project_id || null;
  if (!Object.keys(row).length) return {};
  const supabase = await createClient();
  const { data, error } = await supabase.from("todos").update(row).eq("id", id).select("id");
  return finish(error, !data?.length);
}

/** Put items already on the list under a main task. */
export async function putUnder(parentId: string, ids: string[]): Promise<Result> {
  await requireStaff();
  if (!ids.length) return { error: "Tick at least one item." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("todos").update({ parent_id: parentId }).in("id", ids.slice(0, 200)).select("id");
  return finish(error, !data?.length);
}

/** Delete one item. Subtasks of a deleted main task stay on the list. */
export async function removeItem(id: string): Promise<Result> {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").delete().eq("id", id);
  return finish(error);
}
