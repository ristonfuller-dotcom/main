// "Start a new job like this one": works out what a new job copies from a
// past job. Pure functions, so the date and money math is easy to test; the
// page and the action load the past job's rows and hand them in here, and the
// database function start_job_like() writes the result in one go.
import { defaultType, rowPortions, type CostType } from "./cost-groups";

export type PastTask = {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  actual_start: string | null;
  actual_finish: string | null;
  planned_days: number | null;
  after_task_id: string | null;
  sub_id: string | null;
  sort: number;
};

export type NewTask = {
  key: string; // the past task's id, used to link "waits on"
  after_key: string | null;
  name: string;
  sub_id: string | null;
  start_date: string | null;
  end_date: string | null;
  planned_days: number;
  sort: number;
  /** Where the length came from, shown on the preview. */
  days_from: "actual" | "planned" | "guess";
};

const DAY = 86_400_000;
const toDay = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY;
const fromDay = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => fromDay(toDay(s) + n);
const span = (a: string, b: string) => toDay(b) - toDay(a) + 1;

/**
 * How many days a past task really took: the actual start to the actual
 * finish when both were recorded (the real history), else its planned dates,
 * else the length it was given while it had no dates, else 1 day.
 */
export function taskDays(t: PastTask): { days: number; from: NewTask["days_from"] } {
  if (t.actual_start && t.actual_finish && t.actual_finish >= t.actual_start) {
    return { days: span(t.actual_start, t.actual_finish), from: "actual" };
  }
  if (t.start_date && t.end_date) return { days: span(t.start_date, t.end_date), from: "planned" };
  if (t.planned_days && t.planned_days > 0) return { days: t.planned_days, from: "planned" };
  return { days: 1, from: "guess" };
}

/**
 * The new job's schedule. Every task keeps its sub, its order and what it
 * waits on, and takes the number of days it really took last time.
 *
 * With a start date: a task that waits on another starts the day after that
 * one ends; a task that waits on nothing starts as many days after the new
 * start date as it did after the past job's first task. Tasks that had no
 * dates last time, and tasks waiting on them, stay "Not scheduled yet" with
 * their length, and get dates the moment the task they wait on does.
 *
 * Without a start date every task is "Not scheduled yet" with its length.
 * Tasks come back in an order where each one follows the task it waits on.
 */
export function planSchedule(past: PastTask[], start: string | null): NewTask[] {
  const byId = new Map(past.map((t) => [t.id, t]));
  const starts = past.map((t) => t.start_date).filter((d): d is string => Boolean(d));
  const firstStart = starts.length ? starts.reduce((a, b) => (b < a ? b : a)) : null;

  const out: NewTask[] = [];
  const done = new Map<string, NewTask>();
  const visiting = new Set<string>();
  const ordered = [...past].sort((a, b) => a.sort - b.sort || (a.start_date ?? "9999").localeCompare(b.start_date ?? "9999"));

  const place = (t: PastTask): NewTask => {
    const have = done.get(t.id);
    if (have) return have;
    // A loop can't be saved in the app, but don't hang if old data has one.
    const pred = t.after_task_id && byId.has(t.after_task_id) && !visiting.has(t.after_task_id) ? byId.get(t.after_task_id)! : null;
    visiting.add(t.id);
    const before = pred ? place(pred) : null;
    visiting.delete(t.id);
    const { days, from } = taskDays(t);
    let s: string | null = null;
    if (start) {
      if (before) {
        s = before.end_date ? addDays(before.end_date, 1) : null;
      } else if (t.start_date && firstStart) {
        s = addDays(start, toDay(t.start_date) - toDay(firstStart));
      }
    }
    const n: NewTask = {
      key: t.id,
      after_key: before ? before.key : null,
      name: t.name,
      sub_id: t.sub_id,
      start_date: s,
      end_date: s ? addDays(s, days - 1) : null,
      planned_days: Math.min(days, 3650),
      sort: t.sort,
      days_from: from,
    };
    done.set(t.id, n);
    out.push(n);
    return n;
  };
  for (const t of ordered) place(t);
  return out;
}

export type PastBudgetRow = {
  label: string;
  category: string | null;
  budget: number;
  actual: number;
  /** What was spent, by each cost's type (left out = all of it is the category's type). */
  spentByType?: Partial<Record<CostType, number>>;
};
/** group is the category's cost type; past counts only the parts of the past cost in the picked types. */
export type NewBudgetLine = { category: string; group: CostType; past: number; amount: number };

/** Cost types copied unless unticked: hard and soft costs and the site's running costs. Land, interest, loan fees and taxes depend on the deal, not the building. */
export const DEFAULT_GROUPS: CostType[] = ["hard", "soft", "site_running"];

/**
 * Starting budget for the new job: each of the past job's cost categories in
 * the picked cost types, at what it really cost, scaled by square feet. Costs
 * moved to another type count under that type, so a category whose bills were
 * partly moved to Not job cost copies only the rest.
 *
 * What a category "really cost": on a finished job, the actual cost. On a job
 * still running, the larger of its budget and what has been spent, so a trade
 * that's half paid isn't counted at half price. Categories with no name
 * ("Uncategorized") are left out. Without square feet on both jobs the
 * amounts are copied as they are. Rounded to whole dollars.
 */
export function scaleBudget(
  rows: PastBudgetRow[],
  opts: { finished: boolean; pastSf: number | null; newSf: number | null; groups: CostType[] },
): { lines: NewBudgetLine[]; factor: number; scaled: boolean } {
  const scaled = Boolean(opts.pastSf && opts.pastSf > 0 && opts.newSf && opts.newSf > 0);
  const factor = scaled ? opts.newSf! / opts.pastSf! : 1;
  const want = new Set(opts.groups);
  const merged = new Map<string, NewBudgetLine>();
  for (const r of rows) {
    const category = (r.category ?? r.label ?? "").trim();
    if (!category || category.toLowerCase() === "uncategorized") continue;
    const group = defaultType(category);
    // A line with this category would be left out of the new job, so don't copy it.
    if (group === "not_job_cost") continue;
    const all = opts.finished ? r.actual : Math.max(r.actual, r.budget);
    const parts = rowPortions({ label: category, actual: r.actual, spentByType: r.spentByType }, all);
    const past = parts.filter((p) => want.has(p.type) && p.type !== "not_job_cost").reduce((s, p) => s + p.amount, 0);
    if (!(past > 0)) continue;
    const k = category.toLowerCase();
    const line = merged.get(k) ?? { category, group, past: 0, amount: 0 };
    line.past += past;
    merged.set(k, line);
  }
  const lines = [...merged.values()]
    .map((l) => ({ ...l, past: Math.round(l.past * 100) / 100, amount: Math.round(l.past * factor) }))
    .sort((a, b) => b.amount - a.amount);
  return { lines, factor, scaled };
}
