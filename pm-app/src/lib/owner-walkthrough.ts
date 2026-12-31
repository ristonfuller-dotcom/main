// The walk-through list: what's left before closing. Items are punch list to-dos staff put
// on it, or the owner added. See 20261350000000_owner_portal_round_3.sql.
export type WalkItem = { id: string; title: string; location: string | null; done: boolean; owner_added: boolean; owner_note: string | null };

export type WalkthroughRow = {
  project_id: string;
  walk_on: string | null;
  /** Staff say it's all fixed and ready to check. */
  ready_at: string | null;
  signed_at: string | null;
  signed_name: string | null;
  signed_items: { title: string; location: string | null }[] | null;
};
export type Walkthrough = WalkthroughRow & { items: WalkItem[] };

const allDone = (items: Pick<WalkItem, "done">[]) => items.every((i) => i.done);

/** The owner can sign: staff said it's ready, and nothing has opened again since. */
export const walkReady = (w: Walkthrough) => !w.signed_at && !!w.ready_at && allDone(w.items);

/** Where the list stands, in a few words the owner reads. */
export function walkStanding(w: Walkthrough): string {
  if (w.signed_at) return "Signed off";
  if (walkReady(w)) return "Ready for you to check";
  if (!w.items.length) return "Nothing on the list yet";
  return `${w.items.filter((i) => i.done).length} of ${w.items.length} fixed`;
}
