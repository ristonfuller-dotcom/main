// Job progress from its schedule: each task's % complete, weighted by how many days it runs.
// A task with no dates yet counts for its planned days (1 if none).
export type ProgressTask = { start_date: string | null; end_date: string | null; percent_complete?: number | null; status?: string; planned_days?: number | null };

const days = (t: ProgressTask) =>
  t.start_date && t.end_date
    ? Math.max(1, Math.round((Date.parse(t.end_date) - Date.parse(t.start_date)) / 86400000) + 1)
    : Math.max(1, Number(t.planned_days ?? 1));

/** True when the task has its dates. Tasks without them are "Not scheduled yet". */
export const isDated = <T extends { start_date: string | null; end_date: string | null }>(t: T): t is T & { start_date: string; end_date: string } =>
  Boolean(t.start_date && t.end_date);
export const taskPercent = (t: ProgressTask) => (t.status === "done" ? 100 : Math.min(100, Math.max(0, Number(t.percent_complete ?? 0))));

export function jobProgress(tasks: ProgressTask[]): number | null {
  if (!tasks.length) return null;
  const total = tasks.reduce((s, t) => s + days(t), 0);
  return Math.round(tasks.reduce((s, t) => s + days(t) * taskPercent(t), 0) / total);
}
