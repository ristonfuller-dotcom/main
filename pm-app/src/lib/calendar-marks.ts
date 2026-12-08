export type CalendarMark = { date: string; label: string };
/** Calendar dots for a list of tasks: one on each start day and each finish day. */
export function taskMarks(tasks: { name: string; start_date: string | null; end_date: string | null }[], prefix?: (t: { name: string }) => string): CalendarMark[] {
  const out: CalendarMark[] = [];
  for (const t of tasks) {
    if (!t.start_date || !t.end_date) continue; // no dates yet
    const name = prefix ? prefix(t) : t.name;
    out.push({ date: t.start_date, label: `${name} starts` });
    if (t.end_date !== t.start_date) out.push({ date: t.end_date, label: `${name} finishes` });
  }
  return out;
}
