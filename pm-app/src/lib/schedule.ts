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

// Critical path and slack.
// The job's finish is the last end date on the chart. A task's slack is how many
// days it could run late before it pushes that finish back: either straight
// (it ends before the finish and nothing waits on it), or through the tasks that
// wait on it (each one can only slide until its own slack is used up).
// Tasks with 0 slack are the critical path. Done tasks can't run late, so they
// are never marked critical. Tasks with no dates yet are left out.
export type PathTask = { id: string; start_date: string | null; end_date: string | null; after_task_id?: string | null; status?: string };
export type PathInfo = { finish: string | null; slack: Map<string, number>; critical: Set<string> };

const dayNum = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);

export function criticalPath(tasks: PathTask[]): PathInfo {
  const dated = tasks.filter(isDated);
  const slack = new Map<string, number>();
  const critical = new Set<string>();
  if (!dated.length) return { finish: null, slack, critical };
  const byId = new Map(dated.map((t) => [t.id, t]));
  const finish = Math.max(...dated.map((t) => dayNum(t.end_date)));
  const waiters = new Map<string, PathTask[]>();
  for (const t of dated) {
    if (t.after_task_id && byId.has(t.after_task_id)) {
      const list = waiters.get(t.after_task_id) ?? [];
      list.push(t);
      waiters.set(t.after_task_id, list);
    }
  }
  // Latest day each task can end without moving the finish.
  const lateEnd = new Map<string, number>();
  const visiting = new Set<string>();
  const lf = (t: PathTask & { start_date: string; end_date: string }): number => {
    const known = lateEnd.get(t.id);
    if (known !== undefined) return known;
    if (visiting.has(t.id)) return finish; // loop guard; the database blocks loops anyway
    visiting.add(t.id);
    let v = finish;
    for (const w of waiters.get(t.id) ?? []) {
      const wt = byId.get(w.id)!;
      const length = dayNum(wt.end_date) - dayNum(wt.start_date);
      // The waiting task must start the day after this one ends.
      v = Math.min(v, lf(wt) - length - 1);
    }
    visiting.delete(t.id);
    lateEnd.set(t.id, v);
    return v;
  };
  for (const t of dated) {
    const s = Math.max(0, lf(t) - dayNum(t.end_date));
    slack.set(t.id, s);
    if (s === 0 && t.status !== "done") critical.add(t.id);
  }
  return { finish: new Date(finish * 86400000).toISOString().slice(0, 10), slack, critical };
}

// Estimated completion for a job, shown on Today.
// It is the schedule's finish (the last end date on the chart, same as the
// schedule page). A job with no dated tasks falls back to the job's
// "Target finish". Late is true when the schedule finishes after that target.
export type EstDone = { date: string; from: "schedule" | "target"; target: string | null; late: boolean };

export function estCompletion(tasks: ProgressTask[], target: string | null | undefined): EstDone | null {
  const ends = tasks.filter(isDated).map((t) => t.end_date);
  const finish = ends.length ? ends.reduce((a, b) => (b > a ? b : a)) : null;
  const t = target || null;
  if (finish) return { date: finish, from: "schedule", target: t, late: Boolean(t && finish > t) };
  if (t) return { date: t, from: "target", target: t, late: false };
  return null;
}
