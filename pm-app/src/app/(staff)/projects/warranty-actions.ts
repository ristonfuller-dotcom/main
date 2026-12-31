"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { bool, text } from "@/lib/form";
import { todayLocal } from "@/lib/format";
import { requestOrigin } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";
import { emailWarrantyRepairs } from "@/lib/sub-emails";

const go = (projectId: string, error?: string | null, ok?: string): never => {
  for (const p of [`/projects/${projectId}/warranty`, `/projects/${projectId}`, "/list", "/today"]) revalidatePath(p);
  redirect(`/projects/${projectId}/warranty${error ? `?error=${encodeURIComponent(error)}` : ok ? `?ok=${encodeURIComponent(ok)}` : ""}`);
};
const pid = (fd: FormData) => text(fd, "project_id")!;

/** The subs' year. A blank end means one year. */
export async function setWarrantyDates(fd: FormData) {
  await requireStaff();
  const start = text(fd, "warranty_start");
  const end = start ? text(fd, "warranty_end") : null;
  if (start && end && end < start) go(pid(fd), "The end date is before the finish date.");
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update({ warranty_start: start, warranty_end: end }).eq("id", pid(fd));
  go(pid(fd), error?.message, start ? "Warranty dates saved." : "Warranty dates cleared.");
}

/** A closing: that buyer's year starts here. Adds one, or changes the one named by id. */
export async function saveSale(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const id = text(fd, "id");
  const closed = text(fd, "closed_on");
  const ends = text(fd, "ends_on");
  if (!closed) go(projectId, "Enter the closing date.");
  if (ends && ends < closed!) go(projectId, "The end date is before the closing date.");
  const row = { unit: text(fd, "unit"), buyer: text(fd, "buyer"), closed_on: closed, ends_on: ends, ...(fd.has("client_id") ? { client_id: text(fd, "client_id") } : {}) };
  const supabase = await createClient();
  const { error } = id
    ? await supabase.from("warranty_sales").update(row).eq("id", id).eq("project_id", projectId)
    : await supabase.from("warranty_sales").insert({ ...row, project_id: projectId });
  go(projectId, error?.message, "Sale saved.");
}

export async function deleteSale(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("warranty_sales").delete().eq("id", text(fd, "id")!).eq("project_id", pid(fd));
  go(pid(fd), error?.message, "Sale removed.");
}

/** What happened with the email, in the words shown after Add or Save. */
async function tellSub(ids: string[]): Promise<string> {
  const r = await emailWarrantyRepairs(ids, await requestOrigin());
  return r === "sent" ? " The sub was emailed." : " The email to the sub didn't go out. See Settings, Emails.";
}

export async function addWarrantyItems(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const lines = (text(fd, "titles") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) go(projectId, "Type what needs fixing.");
  const sub = text(fd, "assigned_sub_id");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("todos")
    .insert(
      lines.map((title) => ({
        project_id: projectId,
        kind: "warranty",
        title,
        location: text(fd, "location"),
        assigned_sub_id: sub,
        reported_on: text(fd, "reported_on") ?? todayLocal(),
        due_date: text(fd, "due_date"),
        warranty_sale_id: text(fd, "warranty_sale_id"),
      })),
    )
    .select("id");
  if (error) go(projectId, error.message);
  const told = sub && bool(fd, "email_sub") ? await tellSub(((data ?? []) as { id: string }[]).map((r) => r.id)) : "";
  go(projectId, null, `Added ${lines.length} repair${lines.length > 1 ? "s" : ""}.${told}`);
}

export async function saveWarrantyItem(fd: FormData) {
  await requireStaff();
  const projectId = pid(fd);
  const id = text(fd, "id")!;
  const title = text(fd, "title");
  if (!title) go(projectId, "Type what needs fixing.");
  const sub = text(fd, "assigned_sub_id");
  const supabase = await createClient();
  const { error } = await supabase
    .from("todos")
    .update({ title, location: text(fd, "location"), assigned_sub_id: sub, reported_on: text(fd, "reported_on"), due_date: text(fd, "due_date"), warranty_sale_id: text(fd, "warranty_sale_id") })
    .eq("id", id)
    .eq("kind", "warranty");
  if (error) go(projectId, error.message);
  go(projectId, null, `Saved.${sub && bool(fd, "email_sub") ? await tellSub([id]) : ""}`);
}

export async function setWarrantyDone(fd: FormData) {
  const me = await requireStaff();
  const done = text(fd, "done") === "1";
  const supabase = await createClient();
  const { error } = await supabase
    .from("todos")
    .update({ done_at: done ? new Date().toISOString() : null, done_by_name: done ? me.full_name || me.email : null })
    .eq("id", text(fd, "id")!)
    .eq("kind", "warranty");
  go(pid(fd), error?.message);
}

export async function deleteWarrantyItem(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("todos").delete().eq("id", text(fd, "id")!).eq("kind", "warranty");
  go(pid(fd), error?.message, "Removed.");
}
