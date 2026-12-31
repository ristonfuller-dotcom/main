// Did the sub say yes to their dates? An answer counts only for the exact dates
// and sub it was given for, so a task that moves needs an answer again.
export type DateAnswer = {
  task_id: string;
  sub_id: string;
  start_date: string;
  end_date: string;
  can_make_it: boolean;
  note: string | null;
  by_office: boolean;
};
export type AnswerTask = { id: string; sub_id: string | null; start_date: string | null; end_date: string | null; status: string; percent_complete?: number | null };

/** yes / no = answered for these dates. moved = answered, then the dates changed. none = no answer yet. */
export type AnswerState = "yes" | "no" | "moved" | "none";

/** Home asks once the work is this close. The Schedule page takes an answer any time. */
export const ASK_DAYS = 30;

/** Where a task's dates stand with its sub, or null when there is nothing to ask (no sub, no dates, already started). */
export function answerState(t: AnswerTask, a: DateAnswer | null | undefined, today: string): AnswerState | null {
  if (!t.sub_id || !t.start_date || !t.end_date) return null;
  if (t.status !== "not_started" || Number(t.percent_complete ?? 0) > 0 || t.start_date < today) return null;
  if (!a || a.sub_id !== t.sub_id) return "none";
  if (a.start_date !== t.start_date || a.end_date !== t.end_date) return "moved";
  return a.can_make_it ? "yes" : "no";
}

export const needsAnswer = (s: AnswerState | null) => s === "none" || s === "moved";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** "Mon, Jan 5 to Fri, Jan 9", or just the day when it's one day. */
export const dayRange = (start: string, end: string) => (start === end ? day(start) : `${day(start)} to ${day(end)}`);
