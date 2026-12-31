import "server-only";
import type { createClient } from "./supabase/server";
import { diffPackage, type BidSnapshot, type ChangeItem } from "./bid-changes";

type DB = Awaited<ReturnType<typeof createClient>>;

export type Bidder = { id: string; name: string; email: string | null };
export type PendingChange = {
  scopeId: string;
  title: string;
  changeNo: number;
  items: ChangeItem[];
  /** The package as it was when this was read: what bidders will have been told. */
  now: BidSnapshot;
  /** Everyone still in it: didn't say no, or has a price in. */
  bidders: Bidder[];
};

/** Packages out for bids whose bidders haven't been told about the latest edits. */
export async function pendingBidChanges(supabase: DB, projectId: string): Promise<PendingChange[]> {
  const { data: scopes } = await supabase.from("scopes").select("id, title, bid_told, change_no").eq("project_id", projectId).eq("status", "bidding").order("created_at");
  if (!scopes?.length) return [];
  const { data: snaps, error } = await supabase.rpc("bid_snapshots", { p_project_id: projectId });
  if (error) throw new Error(error.message);
  const now = new Map(((snaps ?? []) as { scope_id: string; snapshot: BidSnapshot }[]).map((s) => [s.scope_id, s.snapshot]));
  const changed = scopes
    .map((s) => {
      const n = now.get(s.id as string);
      const told = s.bid_told as BidSnapshot | null;
      return n && told ? { scopeId: s.id as string, title: s.title as string, changeNo: Number(s.change_no), now: n, items: diffPackage(told, n) } : null;
    })
    .filter((c): c is Omit<PendingChange, "bidders"> => !!c && c.items.length > 0);
  if (!changed.length) return [];
  const ids = changed.map((c) => c.scopeId);
  const [{ data: invites }, { data: bids }, { data: subs }] = await Promise.all([
    supabase.from("scope_invites").select("scope_id, sub_id, response").in("scope_id", ids),
    supabase.from("sub_bids").select("scope_id, sub_id").in("scope_id", ids).eq("status", "submitted"),
    supabase.from("subs").select("id, name, email").order("name"),
  ]);
  const hasBid = new Set((bids ?? []).map((b) => `${b.scope_id}:${b.sub_id}`));
  return changed
    .map((c) => {
      const who = new Set(
        (invites ?? []).filter((i) => i.scope_id === c.scopeId && (i.response !== "wont_bid" || hasBid.has(`${c.scopeId}:${i.sub_id}`))).map((i) => i.sub_id as string),
      );
      return { ...c, bidders: ((subs ?? []) as Bidder[]).filter((s) => who.has(s.id)) };
    })
    .filter((c) => c.bidders.length > 0);
}
