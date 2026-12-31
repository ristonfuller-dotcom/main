// How the full to-do list page (/list) arranges items, as plain functions over rows.
import type { OrderFields } from "./order-ahead";
import { dueBy } from "./today";

export type TodoRow = OrderFields & {
  id: string;
  project_id: string | null;
  parent_id: string | null;
  kind: string;
  title: string;
  notes: string | null;
  location: string | null;
  assigned_sub_id: string | null;
  due_date: string | null;
  planned_for: string | null;
  done_at: string | null;
  created_at: string;
};

export type TodoNode = { item: TodoRow; kids: TodoRow[] };

/** The soonest day anything open in this task falls on, its subtasks included. */
export function nextDay(n: TodoNode): string | null {
  const days = [n.item, ...n.kids].filter((t) => !t.done_at).map(dueBy).filter((d): d is string => !!d);
  return days.sort()[0] ?? null;
}

export const byDate = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);

/**
 * Main tasks with their subtasks under them, soonest first, undated last.
 * A subtask whose main task isn't in the rows stands on its own.
 */
export function todoTree(rows: TodoRow[]): TodoNode[] {
  const ids = new Set(rows.map((r) => r.id));
  const kids = new Map<string, TodoRow[]>();
  const tops: TodoRow[] = [];
  for (const r of rows) {
    if (r.parent_id && ids.has(r.parent_id)) kids.set(r.parent_id, [...(kids.get(r.parent_id) ?? []), r]);
    else tops.push(r);
  }
  // Subtasks stay in the order they were added: that's usually the order of the work.
  return tops
    .map((item) => ({ item, kids: (kids.get(item.id) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)) }))
    .sort((a, b) => byDate(nextDay(a), nextDay(b)) || a.item.created_at.localeCompare(b.item.created_at));
}

/** Does this text have every word of the search? */
export function matches(q: string, ...text: (string | null | undefined)[]): boolean {
  const s = text.join(" ").toLowerCase();
  return q.trim().toLowerCase().split(/\s+/).every((w) => s.includes(w));
}

/** Keep what matches every word. A matching main task keeps all its subtasks; a matching subtask keeps its main task. */
export function searchTree(nodes: TodoNode[], q: string): TodoNode[] {
  if (!q.trim()) return nodes;
  const hit = (t: TodoRow) => matches(q, t.title, t.notes, t.location);
  return nodes.flatMap((n) => (hit(n.item) ? [n] : n.kids.some(hit) ? [{ item: n.item, kids: n.kids.filter(hit) }] : []));
}

/** Open items by the day they fall on, whatever kind they are. Each subtask sits on its own day. */
export function byDay<T extends { day: string | null }>(open: T[], today: string, in7: string): { label: string; rows: T[] }[] {
  const sorted = [...open].sort((a, b) => byDate(a.day, b.day));
  const pick = (f: (d: string | null) => boolean) => sorted.filter((t) => f(t.day));
  return [
    { label: "Late", rows: pick((d) => !!d && d < today) },
    { label: "Today", rows: pick((d) => d === today) },
    { label: "Next 7 days", rows: pick((d) => !!d && d > today && d <= in7) },
    { label: "Later", rows: pick((d) => !!d && d > in7) },
    { label: "No date", rows: pick((d) => !d) },
  ].filter((g) => g.rows.length);
}
