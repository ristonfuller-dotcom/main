// What changed on a bid package since its bidders last heard, in plain words,
// and which bids were priced before a change. No database here.

/** What bidders can see on a package (the database's bid_snapshot). */
export type BidSnapshot = {
  description: string;
  bid_due: string | null;
  items: { label: string; alt: boolean }[];
  files: { id: string; name: string; job: boolean }[];
};
export type ChangeItem = {
  kind: "file_new" | "file_replaced" | "file_gone" | "scope_added" | "scope_cut" | "item_added" | "item_cut" | "due";
  text: string;
  doc_id?: string;
};
/** One notice sent to the bidders on a package. */
export type BidChange = { id: string; scope_id: string; change_no: number; items: ChangeItem[]; note: string | null; reprice: boolean; sent_at: string };

const day = (d: string) =>
  new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** Lines and sentences, so a one-word edit doesn't repeat the whole scope. */
const parts = (s: string) => s.split(/\r?\n|(?<=[.!?;])\s+/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
const without = <T>(list: T[], other: T[], key: (x: T) => string) => {
  const have = new Set(other.map(key));
  return list.filter((x) => !have.has(key(x)));
};

export function diffPackage(was: BidSnapshot, now: BidSnapshot): ChangeItem[] {
  const out: ChangeItem[] = [];
  const isNew = without(now.files, was.files, (f) => f.id);
  const gone = without(was.files, now.files, (f) => f.id);
  for (const f of isNew) {
    // The same file name again, with the old one taken off, is a new version of it.
    const old = gone.findIndex((g) => g.name.toLowerCase() === f.name.toLowerCase());
    if (old >= 0) gone.splice(old, 1);
    out.push({ kind: old >= 0 ? "file_replaced" : "file_new", text: `${old >= 0 ? "New version" : "New file"}: ${f.name}${f.job ? " (whole job)" : ""}`, doc_id: f.id });
  }
  for (const f of gone) out.push({ kind: "file_gone", text: `Taken off, don't use: ${f.name}` });

  const a = parts(was.description);
  const b = parts(now.description);
  const same = (s: string) => s.toLowerCase();
  for (const t of without(b, a, same)) out.push({ kind: "scope_added", text: `What's included now says: ${t}` });
  for (const t of without(a, b, same)) out.push({ kind: "scope_cut", text: `What's included no longer says: ${t}` });

  const key = (i: { label: string; alt: boolean }) => `${i.alt}:${i.label.toLowerCase()}`;
  for (const i of without(now.items, was.items, key)) out.push({ kind: "item_added", text: `Added to the checklist: ${i.label}${i.alt ? " (alternate)" : ""}` });
  for (const i of without(was.items, now.items, key)) out.push({ kind: "item_cut", text: `Off the checklist: ${i.label}${i.alt ? " (alternate)" : ""}` });

  if ((was.bid_due ?? "") !== (now.bid_due ?? "")) {
    out.push({ kind: "due", text: now.bid_due ? `Bids are now due ${day(now.bid_due)}${was.bid_due ? ` (was ${day(was.bid_due)})` : ""}` : "No due date for bids any more" });
  }
  return out;
}

/** A new due date alone doesn't change anyone's price. */
export const movesPrice = (items: ChangeItem[]) => items.some((i) => i.kind !== "due");

/** Was this bid priced before the latest change that can move a price? */
export function onOldPlans(bid: { status: string; change_no?: number | null }, repriceNo: number | null | undefined): boolean {
  return bid.status === "submitted" && Number(bid.change_no ?? 0) < Number(repriceNo ?? 0);
}

/** The bids that can fairly be lined up: old-plan ones only when there is nothing newer. */
export function comparable<B extends { status: string; change_no?: number | null }>(bids: B[], repriceNo: number | null | undefined): B[] {
  const live = bids.filter((b) => b.status !== "withdrawn");
  const current = live.filter((b) => !onOldPlans(b, repriceNo));
  return current.length ? current : live;
}
