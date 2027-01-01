import "server-only";
import type { createClient } from "./supabase/server";
import { buildScopeMap, type MapAnswer, type MapAward, type MapItem, type MapPackage } from "./scope-map";

type DB = Awaited<ReturnType<typeof createClient>>;

/** Load one job's packages, checklists, awards and answers, and build its "Who owns it" map. */
export async function loadScopeMap(supabase: DB, projectId: string) {
  const [{ data: scopes }, { data: contracts }, { data: overrides }] = await Promise.all([
    supabase.from("scopes").select("id, title, trade, status, description").eq("project_id", projectId).order("created_at"),
    supabase.from("subcontracts").select("scope_id, sub_id").eq("project_id", projectId),
    supabase.from("scope_map_owners").select("item_key, handled_by, note").eq("project_id", projectId),
  ]);
  const scopeIds = (scopes ?? []).map((s) => s.id as string);
  const [{ data: items }, { data: bids }, { data: subs }] = scopeIds.length
    ? await Promise.all([
        supabase.from("scope_items").select("id, scope_id, label, is_alternate").in("scope_id", scopeIds).order("sort"),
        supabase.from("sub_bids").select("id, scope_id, sub_id, status, exclusions").in("scope_id", scopeIds),
        supabase.from("subs").select("id, name"),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));

  // Who got each package: a subcontract on it, or a bid marked awarded.
  const awards: MapAward[] = [];
  const seen = new Set<string>();
  const add = (scopeId: string | null, subId: string) => {
    if (!scopeId || seen.has(`${scopeId}:${subId}`)) return;
    seen.add(`${scopeId}:${subId}`);
    const bid = (bids ?? []).find((b) => b.scope_id === scopeId && b.sub_id === subId);
    awards.push({ scope_id: scopeId, sub_id: subId, sub: subName.get(subId) ?? "A sub", bid_id: (bid?.id as string | undefined) ?? null, exclusions: (bid?.exclusions as string | null | undefined) ?? null });
  };
  for (const c of contracts ?? []) add(c.scope_id as string | null, c.sub_id as string);
  for (const b of bids ?? []) if (b.status === "awarded") add(b.scope_id as string, b.sub_id as string);

  const bidIds = awards.map((a) => a.bid_id).filter((x): x is string => Boolean(x));
  const { data: answers } = bidIds.length
    ? await supabase.from("bid_item_answers").select("bid_id, item_id, answer, amount").in("bid_id", bidIds)
    : { data: [] };

  const rows = buildScopeMap({
    packages: (scopes ?? []) as MapPackage[],
    items: (items ?? []) as MapItem[],
    awards,
    answers: ((answers ?? []) as MapAnswer[]).map((a) => ({ ...a, amount: a.amount == null ? null : Number(a.amount) })),
    overrides: (overrides ?? []) as { item_key: string; handled_by: string; note: string | null }[],
  });
  return {
    rows,
    awards,
    scopes: (scopes ?? []) as (MapPackage & { description: string | null })[],
    items: (items ?? []) as MapItem[],
  };
}
