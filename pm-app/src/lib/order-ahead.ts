// Things to order ahead, as plain functions. The order-by date itself is worked
// out in the database (20261311000000_order_ahead.sql) so it moves with the schedule.
import { date } from "./format";

/** The order columns on a to-do. lead_weeks is set only when it's an order. */
export type OrderFields = { order_item?: string | null; lead_weeks?: number | null; needed_for_task_id?: string | null; order_sub_id?: string | null };

const DAY = 86400000;
const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((at(to) - at(from)) / DAY);
const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The day something ordered on `day` should show up. */
export const arrives = (day: string, weeks: number) => new Date(at(day) + weeks * 7 * DAY).toISOString().slice(0, 10);

/** How the order-by date stands today. */
export function orderState(orderBy: string | null, today: string): { late: boolean; text: string } {
  if (!orderBy) return { late: false, text: "No date yet" };
  const left = daysBetween(today, orderBy);
  if (left < 0) return { late: true, text: `${n(-left, "day")} late` };
  if (left === 0) return { late: true, text: "Order today" };
  return { late: false, text: left < 14 ? `${n(left, "day")} left` : `${Math.floor(left / 7)} weeks left` };
}

/** When it lands against when it's needed. Null when it lands in time. */
export function landsLate(orderedOn: string, weeks: number, start: string | null, task: string): string | null {
  if (!start) return null;
  const over = daysBetween(start, arrives(orderedOn, weeks));
  return over > 0 ? `${n(over, "day")} after ${task} starts` : null;
}

/** One line for the to-do list: what it's for and why it's due now. */
export function orderWhy(o: OrderFields, task: { name: string; start_date: string | null } | undefined): string {
  const takes = `takes ${n(o.lead_weeks ?? 0, "week")}`;
  if (!task) return `${takes}, no schedule task picked`;
  return `for ${task.name}, ${task.start_date ? `starts ${date(task.start_date)}` : "not scheduled yet"} · ${takes}`;
}
