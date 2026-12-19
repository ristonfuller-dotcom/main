import Link from "next/link";
import { money } from "@/lib/format";
import { isOver, type JobForecast } from "@/lib/forecast";

/**
 * The job's projected final cost in one box: spent + still to come, against the
 * budget, with the lines running over called out. Used on the job overview and
 * the Budget page.
 */
export function ProjectedFinal({
  f,
  jobDone,
  budgetHref,
  sf,
}: {
  f: JobForecast;
  jobDone: boolean;
  budgetHref?: string;
  sf?: number;
}) {
  if (!f.budget && !f.spent) return null;
  const over = isOver(f);
  const tone = over ? "banner-bad" : "projected-ok";
  return (
    <section className={`card projected ${tone}`}>
      <div className="projected-head">
        <div>
          <div className="projected-label">{jobDone ? "Final cost" : "Projected final cost"}</div>
          <div className="projected-value">{money(f.projected)}</div>
          {sf ? <div className="small muted">{money(Math.round((f.projected / sf) * 100) / 100)} per sq ft</div> : null}
        </div>
        {f.budget > 0 ? (
          <div className="projected-vs">
            <div className={`projected-diff ${over ? "late" : "good-text"}`}>
              {over ? `${money(-f.variance)} over budget` : f.variance >= 1 ? `${money(f.variance)} under budget` : "On budget"}
            </div>
            <div className="small muted">Budget {money(f.budget)}</div>
          </div>
        ) : (
          <div className="projected-vs small muted">No budget yet</div>
        )}
      </div>
      {!jobDone ? (
        <p className="small" style={{ margin: "0.4rem 0 0" }}>
          {money(f.spent)} spent + {money(f.toCome)} still to come.
          <span className="muted"> Still to come = what&apos;s left on sub contracts, plus the full budget for trades not awarded yet.</span>
        </p>
      ) : null}
      {over && f.overLines.length ? (
        <div className="small" style={{ marginTop: "0.4rem" }}>
          <strong>Running over:</strong>{" "}
          {f.overLines.slice(0, 4).map((l, i) => (
            <span key={l.label}>
              {i ? " · " : ""}
              {l.label} {money(l.over)}
            </span>
          ))}
          {f.overLines.length > 4 ? ` · and ${f.overLines.length - 4} more` : ""}
        </div>
      ) : null}
      {f.unbudgeted >= 1 && f.budget > 0 ? (
        <div className="small" style={{ marginTop: "0.25rem" }}>
          Includes {money(f.unbudgeted)} spent on categories with no budget line.
        </div>
      ) : null}
      {budgetHref ? (
        <div className="small" style={{ marginTop: "0.4rem" }}>
          <Link href={budgetHref}>See it line by line</Link>
        </div>
      ) : null}
    </section>
  );
}
