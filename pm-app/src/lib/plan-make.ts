// Turns the trades the owner ticked into draft bid packages. Nothing here sends anything:
// packages are drafts until Review and send. All or nothing, as the signed-in person, so
// row-level security applies.
import "server-only";
import type { Transaction } from "@electric-sql/pglite";
import { asUser } from "@/lib/local/db";
import { checklistFor, tradeMatches } from "./trades";
import { newLabels, packageText, tradeKey } from "./plan-scopes";

export type PlanPick = { trade: string; title: string; summary: string; items: string[]; gaps: string[]; checklist: string[]; past?: string[] };
export type Made = { added: string[]; joined: string[]; skipped: string[]; invited: number };

export async function makePackages(
  userId: string,
  projectId: string,
  readId: string,
  picks: PlanPick[],
  opts: { bidDue: string | null; invite: boolean },
): Promise<Made> {
  return asUser(userId, async (tx) => {
    const { rows: reads } = await tx.query<{ used: string[] }>("select used from public.plan_reads where id = $1 and project_id = $2 and status = 'ready' for update", [readId, projectId]);
    if (!reads[0]) throw new Error("Those drafts are gone. Read the plans again.");
    const used = new Set(reads[0].used.map(tradeKey));
    const { rows: scopes } = await tx.query<{ id: string; title: string; trade: string | null; status: string; description: string | null }>(
      "select id, title, trade, status, description from public.scopes where project_id = $1 order by created_at",
      [projectId],
    );
    const { rows: subs } = opts.invite ? await tx.query<{ id: string; trade: string | null }>("select id, trade from public.subs") : { rows: [] };
    const out: Made = { added: [], joined: [], skipped: [], invited: 0 };

    for (const p of picks) {
      const same = scopes.filter((s) => tradeKey(s.trade || s.title) === tradeKey(p.trade));
      const draft = same.find((s) => s.status === "draft");
      // A second press, or a trade already out for bids: leave it alone. A package made and since deleted can be made again.
      if (same.length && (!draft || used.has(tradeKey(p.trade)))) {
        out.skipped.push(p.title);
        continue;
      }
      const text = packageText(p.summary, p.items, p.gaps, p.past);
      let scopeId: string;
      if (draft) {
        // Never write over what's there: the plan items go underneath.
        scopeId = draft.id;
        await tx.query("update public.scopes set description = $2, bid_due = coalesce(bid_due, $3::date) where id = $1", [scopeId, [draft.description?.trim(), text].filter(Boolean).join("\n\n"), opts.bidDue]);
        out.joined.push(draft.title);
      } else {
        const { rows } = await tx.query<{ id: string }>(
          "insert into public.scopes (project_id, title, trade, description, bid_due, status) values ($1, $2, $3, $4, $5::date, 'draft') returning id",
          [projectId, p.title, p.trade, text, opts.bidDue],
        );
        scopeId = rows[0].id;
        out.added.push(p.title);
      }
      await addItems(tx, scopeId, draft ? [] : checklistFor(p.trade), [...p.checklist, ...(p.past ?? [])]);
      for (const s of subs.filter((s) => tradeMatches(s.trade, p.trade))) {
        const r = await tx.query("insert into public.scope_invites (scope_id, sub_id) values ($1, $2) on conflict do nothing returning sub_id", [scopeId, s.id]);
        out.invited += r.rows.length;
      }
      used.add(tradeKey(p.trade));
      await tx.query("update public.plan_reads set used = array_append(used, $2) where id = $1", [readId, p.trade]);
    }
    return out;
  });
}

/** The usual checklist for the trade (new packages), then the plan's own items. */
async function addItems(tx: Transaction, scopeId: string, usual: string[], fromPlans: string[]) {
  const { rows } = await tx.query<{ label: string; sort: number }>("select label, sort from public.scope_items where scope_id = $1", [scopeId]);
  let sort = Math.max(-1, ...rows.map((r) => r.sort)) + 1;
  for (const label of newLabels(rows.map((r) => r.label), [...usual, ...fromPlans])) {
    await tx.query("insert into public.scope_items (scope_id, label, sort) values ($1, $2, $3)", [scopeId, label, sort++]);
  }
}
