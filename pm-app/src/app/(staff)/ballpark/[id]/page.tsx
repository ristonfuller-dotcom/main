import Link from "next/link";
import { notFound } from "next/navigation";
import { aiEnabled } from "@/lib/ai-writeup";
import { answered, ballpark, closestJobs, COUNTED } from "@/lib/ballpark";
import { loadBallpark } from "@/lib/ballpark-load";
import { roughDollars, wholeDollars } from "@/lib/format";
import { hasSite, readSite, siteCautions } from "@/lib/site";
import { createClient } from "@/lib/supabase/server";
import { deleteBuilding } from "../actions";
import { Questionnaire } from "../Questionnaire";

export const metadata = { title: "Ballpark" };

type SP = { jobs?: string | string[]; up?: string; land?: string; saved?: string; error?: string };

const amount = (v: string | undefined) => {
  const x = Number(String(v ?? "").replace(/[$,%\s]/g, ""));
  return Number.isFinite(x) && x > 0 ? x : 0;
};
export default async function BuildingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const { buildings, jobs, past } = await loadBallpark(await createClient());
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
      jobs={jobs.filter((j) => !taken.has(j.id)).map((j) => ({ id: j.id, name: j.name, address: j.address }))}
      canScan={aiEnabled()}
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
  const r = ballpark(b.facts, using, up);
  const names = using.map((p) => p.job.name).join(" and ");
  const sf = Number(b.facts.square_feet ?? 0);
  const site = readSite(b.facts.site);
  const watch = [...siteCautions(site, b.facts), ...r.cautions];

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
        <Link href="/ballpark">Ballpark</Link>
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
          <Link href="/cost-history#facts">Cost history</Link> page.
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
                  <Link href={own ? `/ballpark/${own.id}#questions` : `/ballpark/new?job=${p.id}`}>Answer for {p.name}</Link>:{" "}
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

          {watch.length || r.leftOut.length ? (
            <>
              <h2>Watch for</h2>
              <ul className="card" style={{ paddingLeft: "2rem" }}>
                {watch.map((c) => (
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
        </>
      )}

      <h2 id="questions">{hasSite(site) ? "The lot and the questions" : "The questions"}</h2>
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
