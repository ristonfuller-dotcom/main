// The building owner's copy of the schedule. Staff keep one schedule; the owner sees
// the names and dates staff last sent them. See 20261301000000_owner_portal_round_2.sql.
import { isDated } from "./schedule";

export type OwnerTask = {
  id: string;
  project_id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  state: "done" | "now" | "next";
  shared_at: string;
};

export const stepsDone = (tasks: Pick<OwnerTask, "state">[]) =>
  tasks.length ? { done: tasks.filter((t) => t.state === "done").length, total: tasks.length } : null;

export function finishOf(tasks: { start_date: string | null; end_date: string | null }[]): string | null {
  const ends = tasks.filter(isDated).map((t) => t.end_date);
  return ends.length ? ends.reduce((a, b) => (b > a ? b : a)) : null;
}

export type StaffTask = { id: string; name: string; start_date: string | null; end_date: string | null; status: string; sub_id: string | null };
export type ShareRow = {
  task_id: string;
  shown: boolean;
  owner_name: string | null;
  shared_name: string | null;
  shared_start: string | null;
  shared_end: string | null;
  shared_at: string | null;
};
export type OwnerRow = {
  task: StaffTask;
  /** Ticked on the staff screen. A task the owner has never been sent starts ticked. */
  shown: boolean;
  name: string;
  share: ShareRow | null;
  isNew: boolean;
  datesChanged: boolean;
  nameChanged: boolean;
  /** The owner is looking at a date that has already gone by. */
  passed: boolean;
};

/** Each task next to what the owner sees now. */
export function ownerRows(tasks: StaffTask[], shares: ShareRow[], today: string): OwnerRow[] {
  const by = new Map(shares.map((s) => [s.task_id, s]));
  return tasks.map((task) => {
    const share = by.get(task.id) ?? null;
    const live = Boolean(share?.shared_at);
    const name = share?.owner_name ?? task.name;
    return {
      task,
      shown: share ? share.shown : true,
      name,
      share,
      isNew: !share,
      datesChanged: live && task.status !== "done" && (share!.shared_start !== task.start_date || share!.shared_end !== task.end_date),
      nameChanged: live && share!.shared_name !== name,
      passed:
        live &&
        ((task.status !== "done" && !!share!.shared_end && share!.shared_end < today) ||
          (task.status === "not_started" && !!share!.shared_start && share!.shared_start < today)),
    };
  });
}

/** How far behind the owner's copy is. Nothing to say until they've been sent a schedule. */
export function ownerBehind(rows: OwnerRow[]): { shared: boolean; count: number } {
  const shared = rows.some((r) => r.share?.shared_at);
  return { shared, count: shared ? rows.filter((r) => r.isNew || r.datesChanged || r.nameChanged).length : 0 };
}

// First words that are too common to point at one sub ("Alaska Electric" vs a task "Electric rough-in").
const COMMON = new Set(
  "alaska alaskan arctic north northern south eastern western valley mountain city state custom quality superior general advanced premier best first home house building builders construction contracting concrete foundation framing roofing electric electrical plumbing heating mechanical drywall paint painting floor flooring siding steel iron excavation dirt site water well septic insulation cabinet cabinets countertop countertops door doors window windows garage tile glass gutter gutters landscape landscaping fire test".split(" "),
);
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);

/** The sub a task name gives away, if any: the whole name, or its first word when that isn't a common one. */
export function subInName(name: string, subs: string[]): string | null {
  const text = ` ${words(name).join(" ")} `;
  for (const sub of subs) {
    const w = words(sub);
    if (!w.length) continue;
    if (text.includes(` ${w.join(" ")} `)) return sub;
    if (w[0].length >= 4 && !COMMON.has(w[0]) && text.includes(` ${w[0]} `)) return sub;
  }
  return null;
}
