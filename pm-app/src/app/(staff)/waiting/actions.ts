"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { safePath, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { cleanLink, emailWaitingHandoff } from "@/lib/waiting";
import { publicUrl } from "@/lib/notify";
import { requestOrigin } from "@/lib/origin";

const go = (to: string, error?: string): never => {
  revalidatePath("/list");
  revalidatePath("/today");
  redirect(`${to}${error ? `${to.includes("?") ? "&" : "?"}error=${encodeURIComponent(error)}` : ""}`);
};
const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

function fields(fd: FormData) {
  return {
    title: (text(fd, "title") ?? "").slice(0, 300),
    details: text(fd, "details")?.slice(0, 4000) ?? null,
    project_id: text(fd, "project_id"),
    owner_id: text(fd, "owner_id"),
    waiting_for: text(fd, "waiting_for")?.slice(0, 200) ?? null,
    contact: text(fd, "contact")?.slice(0, 200) ?? null,
    link: cleanLink(text(fd, "link")),
    due_date: day(text(fd, "due_date")),
  };
}

export async function addWaiting(fd: FormData) {
  const me = await requireStaff();
  const back = safePath(text(fd, "back"), "/list?show=waiting");
  const f = fields(fd);
  if (!f.title) go(back, "Say what's needed.");
  if (text(fd, "link") && !f.link) go(back, "The link has to start with https://");
  const supabase = await createClient();
  const { data, error } = await supabase.from("waiting_items").insert(f).select("id").single();
  if (error || !data) go(back, error?.message ?? "Couldn't save it.");
  await emailWaitingHandoff(data!.id as string, me.id, publicUrl(await requestOrigin()));
  go(back);
}

export async function updateWaiting(fd: FormData) {
  const me = await requireStaff();
  const id = text(fd, "id")!;
  const f = fields(fd);
  if (!f.title) go(`/waiting/${id}`, "Say what's needed.");
  if (text(fd, "link") && !f.link) go(`/waiting/${id}`, "The link has to start with https://");
  const supabase = await createClient();
  const { data: before } = await supabase.from("waiting_items").select("owner_id").eq("id", id).maybeSingle();
  const { error } = await supabase.from("waiting_items").update(f).eq("id", id);
  if (!error && before && before.owner_id !== f.owner_id) await emailWaitingHandoff(id, me.id, publicUrl(await requestOrigin()));
  go(`/waiting/${id}`, error?.message);
}

/** Hand the item to someone, with an optional note for them. */
export async function handOff(fd: FormData) {
  const me = await requireStaff();
  const id = text(fd, "id")!;
  const back = safePath(text(fd, "back"), `/waiting/${id}`);
  const supabase = await createClient();
  const note = text(fd, "note");
  if (note) await supabase.from("waiting_item_notes").insert({ item_id: id, body: note.slice(0, 2000), by_name: me.full_name || me.email });
  const { error } = await supabase.from("waiting_items").update({ owner_id: text(fd, "owner_id") }).eq("id", id);
  if (!error) await emailWaitingHandoff(id, me.id, publicUrl(await requestOrigin()));
  go(back, error?.message);
}

export async function addNote(fd: FormData) {
  const me = await requireStaff();
  const id = text(fd, "id")!;
  const note = text(fd, "note");
  if (!note) go(`/waiting/${id}`, "Type a note.");
  const supabase = await createClient();
  const { error } = await supabase.from("waiting_item_notes").insert({ item_id: id, body: note!.slice(0, 2000), by_name: me.full_name || me.email });
  go(`/waiting/${id}`, error?.message);
}

export async function setWaitingDone(fd: FormData) {
  const me = await requireStaff();
  const id = text(fd, "id")!;
  const done = text(fd, "done") === "1";
  const back = safePath(text(fd, "back"), `/waiting/${id}`);
  const supabase = await createClient();
  const { error } = await supabase
    .from("waiting_items")
    .update({ done_at: done ? new Date().toISOString() : null, done_by_name: done ? me.full_name || me.email : null })
    .eq("id", id);
  go(back, error?.message);
}

export async function deleteWaiting(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("waiting_items").delete().eq("id", text(fd, "id")!);
  go("/list", error?.message);
}
