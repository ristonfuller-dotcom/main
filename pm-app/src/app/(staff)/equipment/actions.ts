"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { attachToEquipment, pickedFiles } from "@/lib/files";

const go = (path: string, msg?: { error?: string; ok?: string }): never => {
  revalidatePath("/equipment");
  revalidatePath(path);
  const q = msg?.error ? `?error=${encodeURIComponent(msg.error)}` : msg?.ok ? `?ok=${encodeURIComponent(msg.ok)}` : "";
  redirect(`${path}${q}`);
};

/** Where a form wants to go back to: only our own pages. */
const back = (fd: FormData, fallback: string) => {
  const b = text(fd, "back");
  return b && b.startsWith("/") && !b.startsWith("//") ? b : fallback;
};

function fields(fd: FormData) {
  const qty = Math.round(Number(text(fd, "quantity") ?? "1"));
  return {
    name: text(fd, "name"),
    category: text(fd, "category"),
    tag: text(fd, "tag"),
    serial: text(fd, "serial"),
    quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
    notes: text(fd, "notes"),
  };
}

const friendly = (m: string) => (/equipment_tag_idx/.test(m) ? "Another item already has that ID number." : m);

export async function addEquipment(fd: FormData) {
  await requireStaff();
  const f = fields(fd);
  if (!f.name) go("/equipment", { error: "Give the item a name." });
  const supabase = await createClient();
  let photos: File[] = [];
  try {
    photos = pickedFiles(fd, "photos");
  } catch (e) {
    go("/equipment", { error: (e as Error).message });
  }
  const { data, error } = await supabase
    .from("equipment")
    .insert({ ...f, project_id: text(fd, "project_id"), since: text(fd, "since") ?? undefined })
    .select("id")
    .single();
  if (error || !data) go("/equipment", { error: friendly(error?.message ?? "Could not add the item.") });
  const id = (data as { id: string }).id;
  try {
    for (const p of photos) await attachToEquipment(supabase, p, id);
  } catch (e) {
    go(`/equipment/${id}`, { error: `Saved, but the photo didn't upload: ${(e as Error).message}` });
  }
  go("/equipment", { ok: `Added ${f.name}.` });
}

export async function saveEquipment(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const f = fields(fd);
  if (!f.name) go(`/equipment/${id}`, { error: "Give the item a name." });
  const status = text(fd, "status") ?? "ok";
  const supabase = await createClient();
  const { error } = await supabase.from("equipment").update({ ...f, status }).eq("id", id);
  go(`/equipment/${id}`, error ? { error: friendly(error.message) } : { ok: "Saved." });
}

/**
 * Copy an item's details into a new item in the yard, then open it for editing.
 * The ID number and serial belong to one physical item, so they start blank.
 * Photos and move history stay with the original.
 */
export async function duplicateEquipment(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { data: src } = await supabase
    .from("equipment")
    .select("name, category, quantity, status, notes")
    .eq("id", id)
    .maybeSingle();
  if (!src) go("/equipment", { error: "That item is gone." });
  const s = src as { name: string; category: string | null; quantity: number; status: string; notes: string | null };
  const { data, error } = await supabase
    .from("equipment")
    .insert({
      name: `${s.name} (copy)`,
      category: s.category,
      quantity: s.quantity,
      status: s.status === "retired" ? "ok" : s.status,
      notes: s.notes,
      project_id: null,
    })
    .select("id")
    .single();
  if (error || !data) go(`/equipment/${id}`, { error: error?.message ?? "Could not copy the item." });
  const newId = (data as { id: string }).id;
  revalidatePath("/equipment");
  redirect(`/equipment/${newId}?edit=1&ok=${encodeURIComponent("Copied. Change the name and give it an ID number, then Save.")}`);
}

/** Move the checked items to a job, or back to the yard. */
export async function moveEquipment(fd: FormData) {
  await requireStaff();
  const ids = fd.getAll("ids").map(String).filter(Boolean);
  const to = text(fd, "to");
  const path = back(fd, "/equipment");
  if (!ids.length) go(path, { error: "Tick the items to move." });
  if (!to) go(path, { error: "Pick where they're going." });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("move_equipment", {
    p_ids: ids,
    p_project_id: to === "yard" ? null : to,
    p_on: text(fd, "moved_on"),
    p_note: text(fd, "note"),
  });
  if (error) go(path, { error: error.message });
  const n = Number(data ?? 0);
  go(path, { ok: n ? `Moved ${n} item${n === 1 ? "" : "s"}.` : "Those items were already there." });
}

export async function uploadEquipmentPhotos(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const supabase = await createClient();
  try {
    const files = pickedFiles(fd, "photos");
    if (!files.length) throw new Error("Pick a photo.");
    for (const f of files) await attachToEquipment(supabase, f, id);
  } catch (e) {
    go(`/equipment/${id}`, { error: (e as Error).message });
  }
  go(`/equipment/${id}`, { ok: "Photo added." });
}

export async function deleteEquipmentPhoto(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("documents").delete().eq("id", text(fd, "doc_id")!).eq("equipment_id", id);
  go(`/equipment/${id}`, error ? { error: error.message } : undefined);
}

export async function deleteEquipment(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  if (fd.get("confirm") !== "on") go(`/equipment/${id}`, { error: "Tick the box to confirm. To keep its history, mark it Retired instead." });
  const supabase = await createClient();
  const { error } = await supabase.from("equipment").delete().eq("id", id);
  if (error) go(`/equipment/${id}`, { error: error.message });
  go("/equipment", { ok: "Deleted." });
}
