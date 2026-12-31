import { date, localDate } from "@/lib/format";
import type { OwnerJob } from "@/lib/owner-portal";
import type { OwnerTask } from "@/lib/owner-schedule";

/** "8 of 12 steps finished", the bar, and the finish date. */
export function OwnerProgress({ j }: { j: OwnerJob }) {
  const pct = j.steps ? Math.round((j.steps.done / j.steps.total) * 100) : 0;
  return (
    <>
      {j.steps ? (
        <>
          <div className="owner-progress" role="img" aria-label={`${j.steps.done} of ${j.steps.total} steps finished`}>
            <div style={{ width: `${pct}%` }} />
          </div>
          <div className="small muted">{j.steps.done} of {j.steps.total} steps finished</div>
        </>
      ) : null}
      {j.finish && j.status !== "done" ? (
        <div>
          {j.finish.from === "schedule" ? "Finish expected" : "Finish date in your contract"}: <strong>{date(j.finish.date)}</strong>
        </div>
      ) : null}
    </>
  );
}

const when = (t: OwnerTask) =>
  !t.start_date || !t.end_date ? "Dates to be set" : t.start_date === t.end_date ? date(t.start_date) : `${date(t.start_date)} to ${date(t.end_date)}`;

export function OwnerSteps({ tasks }: { tasks: OwnerTask[] }) {
  return (
    <ul className="owner-steps">
      {tasks.map((t) => (
        <li key={t.id} className={t.state}>
          <span>{t.name}</span>
          <span className="small muted nowrap">{t.state === "done" ? "Finished" : when(t)}</span>
        </li>
      ))}
    </ul>
  );
}

/** One job's schedule the way its owner sees it: what's going on, what's next, what's finished. */
export function OwnerSchedule({ j }: { j: OwnerJob }) {
  const pick = (s: OwnerTask["state"]) => j.tasks.filter((t) => t.state === s);
  const now = pick("now");
  const next = pick("next");
  const done = pick("done");
  const sent = j.tasks.reduce((a, t) => (t.shared_at > a ? t.shared_at : a), "");
  return (
    <section className="card stack">
      <h2 style={{ margin: 0 }}>{j.name}</h2>
      <OwnerProgress j={j} />
      {j.tasks.length === 0 ? <p className="muted" style={{ margin: 0 }}>Your builder hasn&apos;t shared the schedule yet.</p> : null}
      {now.length ? (
        <div>
          <h3>Under way now</h3>
          <OwnerSteps tasks={now} />
        </div>
      ) : null}
      {next.length ? (
        <div>
          <h3>Coming up</h3>
          <OwnerSteps tasks={next} />
        </div>
      ) : null}
      {done.length ? (
        <div>
          <h3>Finished</h3>
          <OwnerSteps tasks={done} />
        </div>
      ) : null}
      {sent ? (
        <p className="small muted" style={{ margin: 0 }}>
          Dates last updated {date(localDate(sent))}. They can move with weather and deliveries.
        </p>
      ) : null}
    </section>
  );
}
