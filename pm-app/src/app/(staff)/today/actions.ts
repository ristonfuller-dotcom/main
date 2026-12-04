"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { guessJob } from "@/lib/guess-job";

const back = (error?: string): never => {
  revalidatePath("/today");
  redirect(`/today${error ? `?error=${encodeURIComponent(error)}` : ""}`);
};

function whenToDate(when: string | null): string | null {
  if (when === "today" || !when) return todayLocal();
  if (when === "tomorrow") return todayLocal(1);
  if (when === "monday") {
    const d = new Date();
    const add = ((8 - d.getDay()) % 7) || 7;
    return todayLocal(add);
  }
  if (when === "someday") return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(when) ? when : todayLocal();
}

/** One item per line. "Job: thing" is fine too; the job picker wins if set. */
export async function quickAdd(fd: FormData) {
  await requireStaff();
  const lines = (text(fd, "items") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) back("Type something to add.");
  const supabase = await createClient();
  const picked = text(fd, "project_id");
  // No job picked: if the text names one job ("Bills for hyer"), put it on that job.
  const { data: jobs } = picked ? { data: [] } : await supabase.from("projects").select("id, name, status");
  const open = ((jobs ?? []) as { id: string; name: string; status: string }[]).filter((j) => j.status !== "done" && j.status !== "lost");
  const { error } = await supabase.from("todos").insert(
    lines.map((title) => ({
      title: title.slice(0, 500),
      project_id: picked ?? guessJob(title, open)?.id ?? null,
      kind: "todo",
      planned_for: whenToDate(text(fd, "when")),
    })),
  );
  back(error?.message);
}

export async function setDone(fd: FormData) {
  const me = await requireStaff();
  const done = text(fd, "done") === "1";
  const supabase = await createClient();
  const { error } = await supabase
    .from("todos")
    .update({ done_at: done ? new Date().toISOString() : null, done_by_name: done ? me.full_name || me.email : null })
    .eq("id", text(fd, "id")!);
  back(error?.message);
}

/** Put an item on a job (or back to General). */
export async function setJob(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").update({ project_id: text(fd, "project_id") }).eq("id", text(fd, "id")!);
  back(error?.message);
}

export async function moveItem(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").update({ planned_for: whenToDate(text(fd, "when")) }).eq("id", text(fd, "id")!);
  back(error?.message);
}

/** Bring every unfinished item from earlier days onto today. */
export async function carryAll() {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").update({ planned_for: todayLocal() }).lte("planned_for", todayLocal(-1)).is("done_at", null);
  back(error?.message);
}

export async function deleteItem(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").delete().eq("id", text(fd, "id")!);
  back(error?.message);
}
