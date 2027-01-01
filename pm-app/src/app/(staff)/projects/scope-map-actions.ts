"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

const mapPath = (projectId: string) => `/projects/${projectId}/scope-map`;
const go = (projectId: string, msg: { ok?: string; error?: string }, anchor = ""): never => {
  revalidatePath(mapPath(projectId));
  const q = msg.error ? `?error=${encodeURIComponent(msg.error)}` : `?ok=${encodeURIComponent(msg.ok ?? "")}`;
  redirect(`${mapPath(projectId)}${q}${anchor}`);
};

/** Say who handles one item on this job, or clear it. */
export async function setItemOwner(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const key = text(fd, "item_key");
  if (!key) go(projectId, { error: "That item was not found." });
  const who = text(fd, "handled_by")?.slice(0, 120) ?? null;
  const supabase = await createClient();
  if (!who || fd.get("clear") === "1") {
    const { error } = await supabase.from("scope_map_owners").delete().eq("project_id", projectId).eq("item_key", key!);
    if (error) go(projectId, { error: error.message });
    go(projectId, { ok: "Cleared. The map goes back to what the subs' answers say." });
  }
  const { error } = await supabase
    .from("scope_map_owners")
    .upsert({ project_id: projectId, item_key: key, handled_by: who, note: text(fd, "note")?.slice(0, 500) ?? null, updated_at: new Date().toISOString() }, { onConflict: "project_id,item_key" });
  if (error) go(projectId, { error: error.message });
  go(projectId, { ok: `Saved: handled by ${who}.` });
}

/** Put an often-missed item on one package's scope, so the subs bidding it price it. */
export async function addMissedItem(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "scope_id");
  const label = text(fd, "label")?.slice(0, 200);
  if (!scopeId || !label) go(projectId, { error: "Pick the package to add it to." });
  const supabase = await createClient();
  const { data: scope } = await supabase.from("scopes").select("id, title, project_id").eq("id", scopeId!).maybeSingle();
  if (!scope || scope.project_id !== projectId) go(projectId, { error: "That package isn't on this job." });
  const { data: last } = await supabase.from("scope_items").select("sort").eq("scope_id", scopeId!).order("sort", { ascending: false }).limit(1);
  const { error } = await supabase.from("scope_items").insert({ scope_id: scopeId, label, sort: Number(last?.[0]?.sort ?? -1) + 1 });
  if (error) go(projectId, { error: error.message });
  revalidatePath(`/projects/${projectId}/scopes/${scopeId}`);
  go(projectId, { ok: `Added "${label}" to ${scope!.title as string}. Subs who already bid haven't priced it, so let them know.` });
}
