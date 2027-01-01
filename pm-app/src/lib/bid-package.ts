import "server-only";
import type { createClient } from "./supabase/server";
import type { EarlierPackage } from "./scope-start";

type DB = Awaited<ReturnType<typeof createClient>>;

/** Packages on other jobs, newest first, for new ones to start from. */
export async function loadEarlierPackages(supabase: DB, projectId: string): Promise<EarlierPackage[]> {
  const [{ data: scopes }, { data: projects }] = await Promise.all([
    supabase.from("scopes").select("id, title, trade, status, description, project_id").neq("project_id", projectId).order("created_at", { ascending: false }).limit(300),
    supabase.from("projects").select("id, name").neq("id", projectId),
  ]);
  if (!scopes?.length) return [];
  const { data: items } = await supabase.from("scope_items").select("scope_id, label, is_alternate").in("scope_id", scopes.map((s) => s.id as string)).order("sort");
  const job = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const by = new Map<string, EarlierPackage["items"]>();
  for (const i of items ?? []) by.set(i.scope_id as string, [...(by.get(i.scope_id as string) ?? []), { label: i.label as string, is_alternate: Boolean(i.is_alternate) }]);
  return scopes.map((s) => ({
    trade: (s.trade as string | null) ?? null,
    title: s.title as string,
    status: s.status as string,
    job: job.get(s.project_id as string) ?? "another job",
    description: (s.description as string | null) ?? null,
    items: by.get(s.id as string) ?? [],
  }));
}

/** Make the package's lines match. A line whose wording is unchanged keeps the answers subs already gave. */
export async function syncLines(supabase: DB, scopeId: string, lines: string[], alternates: string[]): Promise<string | null> {
  const want = [...lines.map((label) => ({ label, is_alternate: false })), ...alternates.map((label) => ({ label, is_alternate: true }))];
  const { data: have, error: readErr } = await supabase.from("scope_items").select("id, label, is_alternate").eq("scope_id", scopeId);
  if (readErr) return readErr.message;
  const key = (l: { label: unknown; is_alternate: unknown }) => `${l.is_alternate ? 1 : 0}:${String(l.label).toLowerCase()}`;
  const keep = new Map((have ?? []).map((h) => [key(h as { label: string; is_alternate: boolean }), h.id as string]));
  const kept = new Set(want.map((w) => keep.get(key(w))).filter(Boolean));
  const drop = (have ?? []).map((h) => h.id as string).filter((id) => !kept.has(id));
  if (drop.length) {
    const { error } = await supabase.from("scope_items").delete().in("id", drop);
    if (error) return error.message;
  }
  for (const [sort, w] of want.entries()) {
    const id = keep.get(key(w));
    const { error } = id
      ? await supabase.from("scope_items").update({ sort, label: w.label }).eq("id", id)
      : await supabase.from("scope_items").insert({ scope_id: scopeId, ...w, sort });
    if (error) return error.message;
  }
  return null;
}

/** Make the invite list match. Returns who was added, so the caller decides about emails. */
export async function syncInvites(supabase: DB, scopeId: string, subIds: string[]): Promise<{ added: string[]; error: string | null }> {
  const wanted = new Set(subIds);
  const { data: current, error: readErr } = await supabase.from("scope_invites").select("sub_id").eq("scope_id", scopeId);
  if (readErr) return { added: [], error: readErr.message };
  const have = new Set((current ?? []).map((r) => r.sub_id as string));
  const added = [...wanted].filter((s) => !have.has(s));
  const gone = [...have].filter((s) => !wanted.has(s));
  if (added.length) {
    const { error } = await supabase.from("scope_invites").insert(added.map((sub_id) => ({ scope_id: scopeId, sub_id })));
    if (error) return { added: [], error: error.message };
  }
  if (gone.length) {
    const { error } = await supabase.from("scope_invites").delete().eq("scope_id", scopeId).in("sub_id", gone);
    if (error) return { added, error: error.message };
  }
  return { added, error: null };
}
