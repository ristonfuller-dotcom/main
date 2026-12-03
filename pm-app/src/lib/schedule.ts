// Job progress from its schedule: each task's % complete, weighted by how many days it runs.
export type ProgressTask = { start_date: string; end_date: string; percent_complete?: number | null; status?: string };

const days = (t: ProgressTask) => Math.max(1, Math.round((Date.parse(t.end_date) - Date.parse(t.start_date)) / 86400000) + 1);
export const taskPercent = (t: ProgressTask) => (t.status === "done" ? 100 : Math.min(100, Math.max(0, Number(t.percent_complete ?? 0))));

export function jobProgress(tasks: ProgressTask[]): number | null {
  if (!tasks.length) return null;
  const total = tasks.reduce((s, t) => s + days(t), 0);
  return Math.round(tasks.reduce((s, t) => s + days(t) * taskPercent(t), 0) / total);
}
