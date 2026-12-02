import { date } from "@/lib/format";

export type GanttTask = { id: string; name: string; start_date: string; end_date: string; status: string; percent_complete?: number | null; who?: string | null };

const DAY = 86400000;
const t = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** A simple bar chart of tasks over time, with a line for today. */
export function Gantt({ tasks }: { tasks: GanttTask[] }) {
  if (!tasks.length) return null;
  const start = Math.min(...tasks.map((x) => t(x.start_date)));
  const end = Math.max(...tasks.map((x) => t(x.end_date))) + DAY;
  const span = Math.max(end - start, DAY);
  const pct = (ms: number) => `${((ms - start) / span) * 100}%`;
  const today = Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  const color = (s: string) => (s === "done" ? "var(--good)" : s === "in_progress" ? "var(--accent)" : "#9aa7b6");
  return (
    <div className="gantt" role="img" aria-label="Schedule chart">
      <div className="gantt-scale small muted">
        <span>{date(new Date(start).toISOString().slice(0, 10))}</span>
        <span>{date(new Date(end - DAY).toISOString().slice(0, 10))}</span>
      </div>
      <div className="gantt-body">
        {today >= start && today <= end && <div className="gantt-today" style={{ left: `calc(32% + 0.5rem + (68% - 0.5rem) * ${(today - start) / span})` }} title="Today" />}
        {tasks.map((x) => (
          <div key={x.id} className="gantt-row">
            <div className="gantt-label small" title={x.name}>{x.name}{x.who ? <span className="muted"> · {x.who}</span> : null}</div>
            <div className="gantt-track">
              <div
                className="gantt-bar"
                style={{ left: pct(t(x.start_date)), width: `${((t(x.end_date) + DAY - t(x.start_date)) / span) * 100}%`, background: x.status === "done" ? color("done") : "#c9d3df" }}
                title={`${x.name}: ${date(x.start_date)} to ${date(x.end_date)}, ${x.status === "done" ? 100 : (x.percent_complete ?? 0)}% done`}
              >
                {x.status !== "done" && (x.percent_complete ?? 0) > 0 ? (
                  <span className="gantt-fill" style={{ width: `${x.percent_complete}%`, background: color(x.status) }} />
                ) : null}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
