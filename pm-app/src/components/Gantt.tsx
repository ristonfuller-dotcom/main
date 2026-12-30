import { date, todayLocal } from "@/lib/format";
import { TaskJump } from "@/components/TaskJump";

export type GanttTask = { id: string; name: string; start_date: string; end_date: string; status: string; percent_complete?: number | null; who?: string | null; mine?: boolean; critical?: boolean; slack?: number | null };

const DAY = 86400000;
const t = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** "Dec 7" (no year), read in UTC so dates never shift a day. */
const short = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Date marks for the top of the chart: every day, week, two weeks or month, depending on how long the schedule runs. */
function ticks(start: number, end: number): number[] {
  const days = (end - start) / DAY;
  const out: number[] = [];
  if (days > 180) {
    const d = new Date(start);
    let m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    while (m < end) {
      out.push(m);
      const n = new Date(m);
      m = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1);
    }
    return out;
  }
  const step = days <= 14 ? 1 : days <= 70 ? 7 : 14;
  let first = start;
  if (step > 1) {
    // Start on a Monday.
    const dow = new Date(start).getUTCDay();
    first = start + ((8 - dow) % 7) * DAY;
  }
  for (let x = first; x < end; x += step * DAY) out.push(x);
  return out;
}

/** A bar chart of tasks over time, with date marks across the top, each task's start and finish on its bar, and a labeled line for today. With `jump`, clicking a task goes to its row (id "task-…") in the list on the same page. */
export function Gantt({ tasks: all, jump = false }: { jump?: boolean; tasks: (Omit<GanttTask, "start_date" | "end_date"> & { start_date: string | null; end_date: string | null })[] }) {
  // Tasks with no dates yet ("Not scheduled yet") stay off the chart.
  const tasks = all.filter((x): x is typeof x & GanttTask => Boolean(x.start_date && x.end_date));
  if (!tasks.length) return null;
  const start = Math.min(...tasks.map((x) => t(x.start_date)));
  const end = Math.max(...tasks.map((x) => t(x.end_date))) + DAY;
  const span = Math.max(end - start, DAY);
  const frac = (ms: number) => (ms - start) / span;
  const pct = (ms: number) => `${frac(ms) * 100}%`;
  const today = Date.parse(todayLocal() + "T00:00:00Z");
  const showToday = today >= start && today < end;
  const totalDays = Math.round(span / DAY);
  const marks = ticks(start, end);
  const color = (s: string) => (s === "done" ? "var(--good)" : s === "in_progress" ? "var(--accent)" : "#9aa7b6");
  return (
    <div className="gantt" role={jump ? "group" : "img"} aria-label="Schedule chart">
      <div className="gantt-range small muted">
        {date(iso(start))} to {date(iso(end - DAY))} · {totalDays} day{totalDays === 1 ? "" : "s"}
      </div>
      <div className="gantt-head">
        <div className="gantt-label" />
        <div className="gantt-axis small">
          {marks.map((m) => (
            <span key={m} className="gantt-mark" style={{ left: pct(m) }}>{short(m)}</span>
          ))}
          {showToday && (
            <span className="gantt-today-tag" style={{ left: pct(today + DAY / 2) }}>Today {short(today)}</span>
          )}
        </div>
      </div>
      <div className="gantt-body">
        <div className="gantt-grid" aria-hidden="true">
          {marks.map((m) => <span key={m} className="gantt-gridline" style={{ left: pct(m) }} />)}
          {showToday && <span className="gantt-today" style={{ left: pct(today + DAY / 2) }} title={`Today, ${date(iso(today))}`} />}
        </div>
        {tasks.map((x) => {
          const s = t(x.start_date);
          const e = t(x.end_date) + DAY;
          const left = frac(s);
          const width = (e - s) / span;
          const days = Math.round((e - s) / DAY);
          const text = x.start_date === x.end_date ? short(s) : `${short(s)} – ${short(e - DAY)}`;
          // Dates go inside the bar when it is wide enough, otherwise beside it.
          const place = width >= 0.22 ? "in" : left + width <= 0.72 ? "after" : "before";
          const className = `gantt-row${x.mine ? " mine" : ""}${x.critical ? " critical" : ""}`;
          const row = (
            <>
              <div className="gantt-label small" title={x.name}>
                {x.mine ? <span className="badge mine-tag">You</span> : null}
                {x.critical ? <span className="badge crit-tag" title="On the critical path: a delay here pushes back the finish date">!</span> : null}
                {x.name}{x.who ? <span className="muted"> · {x.who}</span> : null}
              </div>
              <div className="gantt-track">
                <div
                  className="gantt-bar"
                  style={{ left: `${left * 100}%`, width: `${width * 100}%`, background: x.status === "done" ? color("done") : undefined }}
                  title={`${x.name}: ${date(x.start_date)} to ${date(x.end_date)} (${days} day${days === 1 ? "" : "s"}), ${x.status === "done" ? 100 : (x.percent_complete ?? 0)}% done${x.critical ? ". Critical: a delay here pushes back the finish date" : x.slack != null && x.status !== "done" ? `. ${x.slack} day${x.slack === 1 ? "" : "s"} of slack` : ""}`}
                >
                  {x.status !== "done" && (x.percent_complete ?? 0) > 0 ? (
                    <span className="gantt-fill" style={{ width: `${x.percent_complete}%`, background: color(x.status) }} />
                  ) : null}
                  {place === "in" && <span className={`gantt-dates${x.status === "done" ? " on-done" : ""}`}>{text}</span>}
                </div>
                {place === "after" && <span className="gantt-dates beside" style={{ left: `calc(${(left + width) * 100}% + 4px)` }}>{text}</span>}
                {place === "before" && <span className="gantt-dates beside" style={{ right: `calc(${(1 - left) * 100}% + 4px)` }}>{text}</span>}
              </div>
            </>
          );
          return jump
            ? <TaskJump key={x.id} taskId={x.id} className={className}>{row}</TaskJump>
            : <div key={x.id} className={className}>{row}</div>;
        })}
      </div>
    </div>
  );
}
