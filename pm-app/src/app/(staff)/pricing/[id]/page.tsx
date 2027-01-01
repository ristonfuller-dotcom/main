import Link from "next/link";
import { notFound } from "next/navigation";
import { answered, ballpark, closestJobs, COUNTED } from "@/lib/ballpark";
import { loadBallpark } from "@/lib/ballpark-load";
import { roughDollars, wholeDollars } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { aiEnabled } from "@/lib/ai-writeup";
import { round2 } from "@/lib/estimate-math";
import { AiWriteUp } from "../AiWriteUp";
import { deleteBuilding, startJob } from "../actions";
import { Questionnaire } from "../Questionnaire";

export const metadata = { title: "Ballpark" };

type SP = { jobs?: string | string[]; up?: string; land?: string; saved?: string; error?: string };

const amount = (v: string | undefined) => {
  const x = Number(String(v ?? "").replace(/[$,%\s]/g, ""));
  return Number.isFinite(x) && x > 0 ? x : 0;
};
export default async function BuildingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const supabase = await createClient();
  const { buildings, jobs, past, quote } = await loadBallpark(supabase);
  const b = buildings.find((x) => x.id === id);
  if (!b) notFound();
  const isPast = past.some((p) => p.job.id === b.projectId);
  const taken = new Set(buildings.filter((x) => x.id !== b.id).map((x) => x.projectId));
  const questionnaire = (
    <Questionnaire
      id={b.id}
      name={b.name}
      projectId={b.projectId}
      facts={b.facts}
      jobs={jobs.filter((j) => !taken.has(j.id)).map((j) => ({ id: j.id, name: j.name }))}
    />
  );

  const closest = closestJobs(
    past.map((p) => p.job),
    b.facts.building_type,
  );
  const ticked = [sp.jobs ?? []].flat();
  const chosen = past.filter((p) => ticked.includes(p.job.id));
  const using = chosen.length ? chosen : past.filter((p) => closest.jobs.includes(p.job));
  const up = Math.min(amount(sp.up), 500);
  const land = amount(sp.land);
  const r = ballpark(b.facts, using, up, quote);
  const names = using.map((p) => p.job.name).join(" and ");
  const sf = Number(b.facts.square_feet ?? 0);

  // One number per trade: the average of what each past job points to, so they add up to the ballpark.
  const lines = r.trades.map((t) => {
    const each = r.jobs.flatMap((j) => j.lines.get(t.trade)?.here ?? []);
    return { trade: t.trade, each, amount: round2(each.reduce((s, v) => s + v, 0) / r.jobs.length) };
  });
  // The write-up goes to an AI, which may not be given numbers read from QuickBooks.
  const ids = using.map((p) => p.job.id);
  const fromQbo = ids.length
    ? await Promise.all([
        supabase.from("cost_entries").select("id").eq("source", "quickbooks").in("project_id", ids).limit(1),
        supabase.from("budget_lines").select("id").eq("from_quickbooks", true).in("project_id", ids).limit(1),
      ])
    : [];
  const noAi = fromQbo.some((x) => x.error || x.data?.length);
  const query = new URLSearchParams();
  if (sp.up) query.set("up", sp.up);
  if (sp.land) query.set("land", sp.land);
  for (const j of ticked) query.append("jobs", j);

  const priceFrom = (
    <form className="card stack" method="get" style={{ margin: "1rem 0" }}>
      <div className="form-grid">
        <label>
          Price increase since those jobs, %
          <input name="up" inputMode="decimal" defaultValue={sp.up ?? ""} placeholder="e.g. 6" />
        </label>
        <label>
          Land price
          <input name="land" inputMode="decimal" defaultValue={sp.land ?? ""} placeholder="e.g. 85,000" />
        </label>
      </div>
      {past.length > 1 || !using.length ? (
        <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
          <legend className="small muted">Price it from</legend>
          <div className="row">
            {past.map((p) => (
              <label key={p.job.id} className="row small" style={{ flexDirection: "row", fontWeight: 400 }}>
                <input type="checkbox" name="jobs" value={p.job.id} defaultChecked={using.includes(p)} />
                {p.job.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div>
        <button className="btn">Update</button>
      </div>
    </form>
  );

  return (
    <>
      <p className="small">
        <Link href="/pricing">Pricing</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{b.name}</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            {[
              b.facts.building_type,
              b.facts.style,
              sf ? `${sf.toLocaleString("en-US")} sq ft` : null,
              `${answered(b.facts)} of ${COUNTED.length} questions answered`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>
      {sp.saved ? <p className="success">Saved.</p> : null}
      {sp.error ? <p className="error">{sp.error}</p> : null}

      {isPast ? (
        <p className="notice">This job has real costs, so new buildings are priced from it. The answers below make that sharper.</p>
      ) : !past.length ? (
        <p className="notice">
          Saved, but there is no past job to price it from yet. A job needs costs and square feet. Add square feet on the{" "}
          <Link href="/pricing#past">Pricing</Link> page.
        </p>
      ) : !sf ? (
        <p className="notice">Add square feet below to see a ballpark.</p>
      ) : !using.length ? (
        <div className="stack">
          <p className="notice" style={{ margin: 0 }}>
            {b.facts.building_type
              ? "You have no past job of this kind with costs and square feet, so there is no ballpark. Homes and commercial buildings are never mixed for you."
              : "Answer What kind of building? below to see a ballpark. That keeps homes and commercial buildings from pricing each other."}
          </p>
          {b.facts.building_type ? priceFrom : null}
        </div>
      ) : (
        <>
          <div className="stats" style={{ marginBottom: "1rem" }}>
            <div className="stat">
              <div className="label">Construction ballpark</div>
              <div className="value">{roughDollars(r.construction)}</div>
              {using.length > 1 ? (
                <div className="small muted">
                  {roughDollars(r.low)} to {roughDollars(r.high)}
                </div>
              ) : null}
            </div>
            <div className="stat">
              <div className="label">Per square foot</div>
              <div className="value">{wholeDollars(r.perSf)}</div>
            </div>
            <div className="stat">
              <div className="label">Loan, insurance, taxes</div>
              <div className="value">{roughDollars(r.loanAndInsurance)}</div>
              <div className="small muted">By square feet</div>
            </div>
            <div className="stat">
              <div className="label">{land ? "All in, with land" : "All in, before land"}</div>
              <div className="value">{roughDollars(r.construction + r.loanAndInsurance + land)}</div>
            </div>
          </div>

          <div className="notice small stack" style={{ marginBottom: "1rem" }}>
            <div>
              Priced from {names}.{" "}
              {!chosen.length && closest.match === "kind" ? "No past job is exactly the same type, so this uses the closest kind you have. " : ""}
              {using.length === 1 ? "With one past job there is no range to show, so treat it as a starting point." : ""}
            </div>
            {r.askPast.map((p) => {
              const own = buildings.find((x) => x.projectId === p.id);
              return (
                <div key={p.id}>
                  <Link href={own ? `/pricing/${own.id}#questions` : `/pricing/new?job=${p.id}`}>Answer for {p.name}</Link>:{" "}
                  {p.questions.join(", ")}. Those parts are priced by square feet until then.
                </div>
              );
            })}
            {r.askHere.length ? (
              <div>
                <a href="#questions">Still blank for this building</a>: {r.askHere.join(", ")}.
              </div>
            ) : null}
          </div>

          {r.cautions.length || r.leftOut.length ? (
            <>
              <h2>Watch for</h2>
              <ul className="card" style={{ paddingLeft: "2rem" }}>
                {r.cautions.map((c) => (
                  <li key={c}>{c}</li>
                ))}
                {r.leftOut.map((l) => (
                  <li key={l.trade}>
                    {l.trade} left out: {l.why}.
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          {priceFrom}

          <h2>By trade</h2>
          <div className="card table-wrap sticky-first">
            <table>
              <thead>
                <tr>
                  <th>Trade</th>
                  {r.jobs.map((j) => (
                    <th key={j.id} className="right">
                      {r.jobs.length > 1 ? `Going by ${j.name}` : "This building"}
                    </th>
                  ))}
                  <th>How it was scaled</th>
                </tr>
              </thead>
              <tbody>
                {r.trades.map((t) => (
                  <tr key={t.trade}>
                    <td>{t.trade}</td>
                    {r.jobs.map((j) => {
                      const l = j.lines.get(t.trade);
                      return (
                        <td key={j.id} className="right">
                          {l ? (
                            <>
                              <strong>{roughDollars(l.here)}</strong>
                              <div className="small muted">
                                {wholeDollars(l.past)} on {j.name}
                              </div>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      );
                    })}
                    <td className="small">
                      {t.follows}
                      {t.fellBack ? <div className="muted">Answers missing, so square feet filled in</div> : null}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>Construction</strong>
                  </td>
                  {r.jobs.map((j) => (
                    <td key={j.id} className="right">
                      <strong>{roughDollars(j.construction)}</strong>
                    </td>
                  ))}
                  <td />
                </tr>
              </tbody>
            </table>
          </div>

          {!b.projectId && lines.length ? (
            <form action={startJob} className="card stack" style={{ marginTop: "1rem" }}>
              <h2 style={{ margin: 0 }}>Start a job with this budget</h2>
              <input type="hidden" name="building_id" value={b.id} />
              <input type="hidden" name="query" value={query.toString()} />
              <input type="hidden" name="lines" value={JSON.stringify(lines.map((l) => ({ category: l.trade, amount: l.amount })))} />
              <input type="hidden" name="from_quickbooks" value={noAi ? "yes" : "no"} />
              <div className="form-grid">
                <label>
                  Job name
                  <input name="name" required maxLength={120} defaultValue={b.name} />
                </label>
              </div>
              <p className="muted small" style={{ margin: 0 }}>
                Makes a job in Getting bids with one budget line per trade above. You can change every line after.
              </p>
              <div>
                <button className="btn primary">Create job</button>
              </div>
            </form>
          ) : null}
          {noAi ? (
            <p className="small muted">No AI write-up here: these jobs have costs from QuickBooks, which can&apos;t be shared with the AI.</p>
          ) : lines.length ? (
            <AiWriteUp
              enabled={aiEnabled()}
              input={JSON.stringify({
                squareFeet: sf,
                units: b.facts.units ?? null,
                jobType: b.facts.building_type ?? null,
                escalationPct: up,
                notes: "",
                jobs: using.map(({ job }) => ({ name: job.name, squareFeet: job.squareFeet, total: job.buildCost, perSf: round2(job.buildCost / (job.squareFeet || 1)), basis: job.status === "done" ? "actual" : "budget" })),
                categories: lines.map((l) => ({ category: l.trade, avg: round2(l.amount / sf), min: round2(Math.min(...l.each) / sf), max: round2(Math.max(...l.each) / sf), jobsWithIt: l.each.length, suggested: l.amount })),
                total: r.construction,
              })}
            />
          ) : null}
        </>
      )}

      <h2 id="questions">The questions</h2>
      {questionnaire}
      <details style={{ marginTop: "1.5rem" }}>
        <summary className="small muted">Delete these answers</summary>
        <form action={deleteBuilding} className="row" style={{ marginTop: "0.5rem" }}>
          <input type="hidden" name="id" value={b.id} />
          <span className="small">{b.projectId ? "The job and its costs stay." : "This can't be undone."}</span>
          <button className="btn small danger">Yes, delete</button>
        </form>
      </details>
    </>
  );
}
