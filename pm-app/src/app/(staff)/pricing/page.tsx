import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { loadHistory } from "@/lib/cost-history-load";
import {
  BUILDING_TYPES,
  NO_TYPE,
  UNDER_WAY,
  pickJobs,
  tradeAveragesByKind,
  TRADE_SECTIONS,
  dollarsPerSf,
  tradeRows,
  typeAverages,
  type JobSummary,
} from "@/lib/cost-history";
import { JOB_COST_TYPES, TYPE_HELP, TYPE_LABEL } from "@/lib/cost-groups";
import { date, money, PROJECT_STATUS_LABEL, roughDollars, wholeDollars, type ProjectStatus } from "@/lib/format";
import { answered, ballpark, closestJobs, COUNTED, QUESTIONS } from "@/lib/ballpark";
import { loadBallpark } from "@/lib/ballpark-load";
import { saveCounterQuote, saveJobFacts } from "./actions";

export const metadata = { title: "Pricing" };

type SP = { type?: string; jobs?: string | string[]; expected?: string; saved?: string; deleted?: string; quote?: string; error?: string };

const sfText = (v: number | null) => (v === null ? "—" : `${money(v)}/sf`);
const whole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
/** Whole dollars: cents are noise when comparing jobs. */
const dollars = (v: number) => whole.format(v);

const materials = QUESTIONS.flatMap((q) => (q.key === "counter_top" && q.kind === "choice" ? q.options : []));

/** Dollars with $/sf under it, or just dollars when the job has no square feet. */
function Cell({ amount, sf }: { amount: number; sf: number | null }) {
  if (!amount) return <span className="muted">—</span>;
  const per = sf ? dollarsPerSf(amount, sf) : null;
  return (
    <>
      <strong>{per !== null ? `${money(per)}/sf` : dollars(amount)}</strong>
      {per !== null ? <div className="small muted">{dollars(amount)}</div> : null}
    </>
  );
}

/**
 * Pricing, all in one place: price a building, see what past jobs cost, and
 * keep the past jobs' facts that make both sharper.
 */
export default async function PricingPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const supabase = await createClient();
  const expected = sp.expected === "1";
  const typeFilter = sp.type?.trim() || "";
  const chosenIds = sp.jobs ? [sp.jobs].flat() : [];
  const [{ all }, { buildings, past, quote }] = await Promise.all([loadHistory(supabase, { expected }), loadBallpark(supabase)]);
  const pastIds = new Set(past.map((p) => p.job.id));
  const ideas = buildings.filter((b) => !b.projectId || !pastIds.has(b.projectId));
  const pastJobs = past.map((p) => p.job);
  const ofType = all.filter((j) => !typeFilter || j.buildingType === typeFilter);
  const jobs = pickJobs(all, typeFilter, chosenIds);
  const picked = new Set(jobs.map((j) => j.id));
  const narrowed = jobs.length < ofType.length;
  const averages = typeAverages(jobs);
  const trades = tradeRows(jobs);
  // Homes and commercial buildings each get their own average.
  const kinds = tradeAveragesByKind(jobs);
  const usedTypes = [...new Set(all.map((j) => j.buildingType))].filter((t) => t !== NO_TYPE);
  const typeChoices = [...new Set([...BUILDING_TYPES, ...usedTypes])];
  const noSf = jobs.filter((j) => !j.squareFeet);
  const building = jobs.filter((j) => UNDER_WAY.includes(j.status));
  const notStarted = jobs.filter((j) => j.status !== "done" && !UNDER_WAY.includes(j.status));

  const query = new URLSearchParams();
  if (typeFilter) query.set("type", typeFilter);
  if (expected) query.set("expected", "1");
  if (narrowed) for (const j of jobs) query.append("jobs", j.id);
  const back = `/pricing${query.size ? `?${query}` : ""}`;

  const questions = (jobId: string) => {
    const p = past.find((x) => x.job.id === jobId);
    const own = buildings.find((b) => b.projectId === jobId);
    if (!p && !own) return <span className="small muted">Needs square feet and costs</span>;
    return (
      <>
        <Link className="btn small" href={own ? `/pricing/${own.id}#questions` : `/pricing/new?job=${jobId}`}>
          {own ? "Change answers" : "Answer"}
        </Link>{" "}
        <span className="small muted">
          {answered(p?.facts ?? own!.facts)} of {COUNTED.length}
        </span>
      </>
    );
  };
  const groupsShown = JOB_COST_TYPES.filter((g) => jobs.some((j) => j.byType[g]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Pricing</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            Price a new building from what your past jobs really cost.
          </p>
        </div>
        <Link className="btn primary" href="/pricing/new">
          Price a building
        </Link>
      </div>
      {sp.error ? <p className="error">{sp.error}</p> : null}
      {sp.saved ? <p className="success">Saved.</p> : null}
      {sp.deleted ? <p className="success">Deleted.</p> : null}
      {sp.quote ? <p className="success">Countertop price saved.</p> : null}

      <h2>Buildings you&apos;re pricing</h2>
      {ideas.length ? (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Building</th>
                <th className="right">Square feet</th>
                <th className="right">Construction ballpark</th>
                <th className="right">Per sq ft</th>
              </tr>
            </thead>
            <tbody>
              {ideas.map((b) => {
                const from = closestJobs(pastJobs, b.facts.building_type).jobs;
                const r = ballpark(b.facts, past.filter((p) => from.includes(p.job)), 0, quote);
                return (
                  <tr key={b.id}>
                    <td>
                      <Link href={`/pricing/${b.id}`}>{b.name}</Link>
                      <div className="small muted">{[b.facts.building_type, b.facts.style].filter(Boolean).join(", ")}</div>
                    </td>
                    <td className="right">{b.facts.square_feet ? Number(b.facts.square_feet).toLocaleString("en-US") : "—"}</td>
                    <td className="right">
                      <strong>{r.construction ? roughDollars(r.construction) : "—"}</strong>
                    </td>
                    <td className="right">{r.perSf ? wholeDollars(r.perSf) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="card">No buildings yet. Press Price a building to do your first one.</p>
      )}

      <details className="card" open={!!sp.quote}>
        <summary>{quote ? `Countertops: ${quote.supplier} quote, ${wholeDollars(quote.sfPrice)} a sq ft${quote.quotedOn ? `, ${date(quote.quotedOn)}` : ""}` : "Have a countertop quote? Add it"}</summary>
        <p className="small muted">New buildings use it instead of what past jobs paid for countertops.</p>
        <form action={saveCounterQuote} className="stack" style={{ marginTop: "0.75rem" }}>
          <div className="form-grid">
            <label>
              Who quoted it?
              <input name="supplier" required maxLength={120} defaultValue={quote?.supplier ?? ""} />
            </label>
            <label>
              Date of the quote
              <input name="quoted_on" type="date" defaultValue={quote?.quotedOn ?? ""} />
            </label>
            <label>
              Material
              <select name="material" defaultValue={quote?.material ?? ""}>
                <option value="">Not sure</option>
                {materials.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <label>
              Price per square foot of top
              <input name="sf_price" inputMode="decimal" required defaultValue={quote?.sfPrice ?? ""} />
            </label>
            <label>
              Square feet in the kitchen they quoted, island included
              <input name="kitchen_sf" inputMode="decimal" required defaultValue={quote?.kitchenSf ?? ""} />
            </label>
            <label>
              Each sink cutout
              <input name="sink_price" inputMode="decimal" defaultValue={quote?.sinkPrice ?? ""} placeholder="0" />
            </label>
          </div>
          <div>
            <button className="btn primary">Save</button>
          </div>
        </form>
      </details>

      <div className="page-head" id="costs">
        <h2 style={{ marginBottom: 0 }}>What past jobs cost</h2>
        <a className="btn" href={`/exports/cost-history${query.size ? `?${query}` : ""}`}>
          Download for Excel
        </a>
      </div>
      <form className="card stack" method="get" action="/pricing#costs">
        <div className="form-grid">
          <label>
            Building type
            <select name="type" defaultValue={typeFilter}>
              <option value="">All types</option>
              {[...new Set(all.map((j) => j.buildingType))].sort().map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label>
            Jobs still building count
            <select name="expected" defaultValue={expected ? "1" : ""}>
              <option value="">What was spent so far</option>
              <option value="1">Expected final (budget, or spent if higher)</option>
            </select>
          </label>
        </div>
        {ofType.length > 1 ? (
          <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
            <legend className="small muted">Jobs to compare</legend>
            <div className="row">
              {ofType.map((j) => (
                <label key={j.id} className="row small" style={{ flexDirection: "row", fontWeight: 400 }}>
                  <input type="checkbox" name="jobs" value={j.id} defaultChecked={picked.has(j.id)} />
                  {j.name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div>
          <button className="btn primary">Show</button>
        </div>
      </form>

      {jobs.length === 0 ? (
        <p className="card">No jobs with costs match. Pick another building type or tick more jobs.</p>
      ) : (
        <>
          {noSf.length || building.length || notStarted.length ? (
            <div className="notice small" style={{ margin: "1rem 0" }}>
              {noSf.length ? (
                <div>
                  No square feet yet, so left out of the $/sf averages: {noSf.map((j) => j.name).join(", ")}. Add it in{" "}
                  <a href="#past">Your past jobs</a> below.
                </div>
              ) : null}
              {building.length ? (
                <div>
                  Still building, so their numbers are {expected ? "the expected final" : "what was spent so far"}:{" "}
                  {building.map((j) => j.name).join(", ")}.
                </div>
              ) : null}
              {notStarted.length ? (
                <div>Not under way yet, so only what was spent counts: {notStarted.map((j) => j.name).join(", ")}.</div>
              ) : null}
            </div>
          ) : null}

          <h3>Average by building type</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            All dollars ÷ all square feet of the jobs of that type, so a big job counts more than a small one.
          </p>
          <div className="card table-wrap sticky-first">
            <table>
              <thead>
                <tr>
                  <th>Building type</th>
                  <th className="right">Jobs</th>
                  <th className="right">Sq ft</th>
                  <th className="right">Total build cost</th>
                  {groupsShown.map((g) => (
                    <th key={g} className="right" title={TYPE_HELP[g]}>
                      {TYPE_LABEL[g]}
                    </th>
                  ))}
                  <th className="right">All-in build $/sf</th>
                </tr>
              </thead>
              <tbody>
                {averages.map((a) => (
                  <tr key={a.buildingType}>
                    <td>{a.buildingType}</td>
                    <td className="right">
                      {a.jobs}
                      {a.jobsWithSf < a.jobs ? <div className="small muted">{a.jobs - a.jobsWithSf} without sq ft</div> : null}
                    </td>
                    <td className="right">{a.squareFeet ? a.squareFeet.toLocaleString("en-US") : "—"}</td>
                    <td className="right">{dollars(a.buildCost)}</td>
                    {groupsShown.map((g) => (
                      <td key={g} className="right">
                        {sfText(a.perSf[g])}
                      </td>
                    ))}
                    <td className="right">
                      <strong>{sfText(a.buildPerSf)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>Jobs side by side</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            $/sf on top, dollars under it. Build cost is every job cost: rows marked Not job cost (rental operations) are left out.
          </p>
          <div className="card table-wrap sticky-first">
            <table>
              <thead>
                <tr>
                  <th />
                  {jobs.map((j) => (
                    <th key={j.id} className="right">
                      <Link href={`/projects/${j.id}/budget`}>{j.name}</Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Building type</td>
                  {jobs.map((j) => (
                    <td key={j.id} className="right small">
                      {j.buildingType === NO_TYPE ? <a href="#past">Add</a> : j.buildingType}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Status</td>
                  {jobs.map((j) => (
                    <td key={j.id} className="right small">
                      {PROJECT_STATUS_LABEL[j.status as ProjectStatus] ?? j.status}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Square feet</td>
                  {jobs.map((j) => (
                    <td key={j.id} className="right">
                      {j.squareFeet ? j.squareFeet.toLocaleString("en-US") : <a href="#past">Add</a>}
                    </td>
                  ))}
                </tr>
                {groupsShown.map((g) => (
                  <tr key={g}>
                    <td title={TYPE_HELP[g]}>{TYPE_LABEL[g]}</td>
                    {jobs.map((j) => (
                      <td key={j.id} className="right">
                        <Cell amount={j.byType[g]} sf={j.squareFeet} />
                      </td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>Build cost, all-in</strong>
                  </td>
                  {jobs.map((j) => (
                    <td key={j.id} className="right">
                      <Cell amount={j.buildCost} sf={j.squareFeet} />
                    </td>
                  ))}
                </tr>
                {jobs.some((j) => j.notJobCost) ? (
                  <tr>
                    <td className="muted" title={TYPE_HELP.not_job_cost}>
                      Not job cost, left out
                    </td>
                    {jobs.map((j) => (
                      <td key={j.id} className="right muted">
                        {j.notJobCost ? dollars(j.notJobCost) : "—"}
                      </td>
                    ))}
                  </tr>
                ) : null}
                {jobs.some((j) => j.units) ? (
                  <tr>
                    <td>Build cost per unit</td>
                    {jobs.map((j) => (
                      <td key={j.id} className="right">
                        {j.units ? `${dollars(j.buildCost / j.units)} (${j.units} units)` : "—"}
                      </td>
                    ))}
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <h3>By trade</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            Hard and soft costs only, grouped by trade. The average leaves out jobs that didn&apos;t have that trade, so one job
            without a well doesn&apos;t pull the well price down.
            {kinds.length > 1 ? " Homes and commercial buildings are averaged apart." : ""}
          </p>
          <div className="card table-wrap sticky-first">
            <table>
              <thead>
                <tr>
                  <th>Trade</th>
                  {jobs.map((j) => (
                    <th key={j.id} className="right">
                      <Link href={`/projects/${j.id}/budget`}>{j.name}</Link>
                    </th>
                  ))}
                  {kinds.map((k) => (
                    <th key={k.kind} className="right">
                      {k.label}
                    </th>
                  ))}
                </tr>
              </thead>
              {TRADE_SECTIONS.map((section) => {
                const rows = trades.filter((t) => t.section === section);
                if (!rows.length) return null;
                const sectionTotal = (j: JobSummary) => rows.reduce((s, t) => s + (t.perJob.get(j.id) ?? 0), 0);
                return (
                  <tbody key={section}>
                    <tr>
                      <th colSpan={jobs.length + 1 + kinds.length} style={{ textAlign: "left" }}>
                        {section}
                        {section === "Not sorted yet" ? (
                          <span className="small muted" style={{ fontWeight: 400, textTransform: "none", marginLeft: 8 }}>
                            Costs with no category. Open the job&apos;s Budget page and use Sort these vendors.
                          </span>
                        ) : null}
                      </th>
                    </tr>
                    {rows.map((t) => (
                      <tr key={t.trade}>
                        <td>{t.trade}</td>
                        {jobs.map((j) => (
                          <td key={j.id} className="right">
                            <Cell amount={t.perJob.get(j.id) ?? 0} sf={j.squareFeet} />
                          </td>
                        ))}
                        {kinds.map((k) => {
                          const a = k.byTrade.get(t.trade);
                          return (
                            <td key={k.kind} className="right">
                              {!a ? (
                                <span className="muted">—</span>
                              ) : a.perSf === null ? (
                                <span className="small muted">needs sq ft</span>
                              ) : (
                                <strong>{sfText(a.perSf)}</strong>
                              )}
                              {a && k.jobs > 1 ? (
                                <div className="small muted">
                                  {a.jobsWithIt} of {k.jobs} jobs
                                  {a.low !== null && a.high !== null && a.low !== a.high ? `, ${money(a.low)} to ${money(a.high)}` : ""}
                                </div>
                              ) : null}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {rows.length > 1 ? (
                      <tr>
                        <td className="muted">{section} total</td>
                        {jobs.map((j) => (
                          <td key={j.id} className="right muted">
                            <Cell amount={sectionTotal(j)} sf={j.squareFeet} />
                          </td>
                        ))}
                        {kinds.length ? <td colSpan={kinds.length} /> : null}
                      </tr>
                    ) : null}
                  </tbody>
                );
              })}
            </table>
          </div>
        </>
      )}

      <h2 id="past">Your past jobs</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        Square feet is what $/sf and new buildings are priced from. Answer the questions too, and a new building is also priced by things like bathrooms and
        feet of countertop.
      </p>
      <datalist id="building-types">
        {typeChoices.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <div className="card table-wrap sticky-first">
        <table>
          <thead>
            <tr>
              <th>Job</th>
              <th>Building type, square feet, units</th>
              <th>Questions</th>
            </tr>
          </thead>
          <tbody>
            {all.map((j) => (
              <tr key={j.id}>
                <td>{j.name}</td>
                <td>
                  <form action={saveJobFacts} className="row" style={{ flexWrap: "wrap" }}>
                    <input type="hidden" name="project_id" value={j.id} />
                    <input type="hidden" name="back" value={back} />
                    <input
                      name="project_type"
                      list="building-types"
                      aria-label={`Building type for ${j.name}`}
                      defaultValue={j.buildingType === NO_TYPE ? "" : j.buildingType}
                      placeholder="Pick or type"
                    />
                    <input
                      name="square_feet"
                      inputMode="decimal"
                      aria-label={`Square feet for ${j.name}`}
                      defaultValue={j.squareFeet ?? ""}
                      placeholder="Sq ft"
                      style={{ width: "7rem" }}
                    />
                    <input
                      name="units"
                      inputMode="numeric"
                      aria-label={`Units for ${j.name}`}
                      defaultValue={j.units ?? ""}
                      placeholder="Units"
                      style={{ width: "5rem" }}
                    />
                    <button className="btn">Save</button>
                  </form>
                </td>
                <td className="nowrap">{questions(j.id)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
