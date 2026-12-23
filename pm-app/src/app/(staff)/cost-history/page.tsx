import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { loadHistory } from "@/lib/cost-history-load";
import {
  BUILDING_TYPES,
  NO_TYPE,
  UNDER_WAY,
  mixesKinds,
  pickJobs,
  TRADE_SECTIONS,
  dollarsPerSf,
  tradeRows,
  typeAverages,
  type JobSummary,
} from "@/lib/cost-history";
import { JOB_COST_TYPES, TYPE_HELP, TYPE_LABEL } from "@/lib/cost-groups";
import { money } from "@/lib/format";
import { saveJobFacts } from "./actions";

export const metadata = { title: "Cost history" };

type SP = { type?: string; jobs?: string | string[]; expected?: string; saved?: string; error?: string };

const sfText = (v: number | null) => (v === null ? "—" : `${money(v)}/sf`);
const whole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
/** Whole dollars: cents are noise when comparing jobs. */
const dollars = (v: number) => whole.format(v);
const STATUS_WORD: Record<string, string> = {
  done: "Done",
  lead: "Lead",
  bidding: "Bidding",
  signed: "Signed",
  active: "Building",
  punch_list: "Punch list",
};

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

export default async function CostHistoryPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const supabase = await createClient();
  const expected = sp.expected === "1";
  const typeFilter = sp.type?.trim() || "";
  const chosenIds = sp.jobs ? [sp.jobs].flat() : [];
  const { all } = await loadHistory(supabase, { expected });
  const ofType = all.filter((j) => !typeFilter || j.buildingType === typeFilter);
  const jobs = pickJobs(all, typeFilter, chosenIds);
  const picked = new Set(jobs.map((j) => j.id));
  const narrowed = jobs.length < ofType.length;
  const averages = typeAverages(jobs);
  const trades = tradeRows(jobs);
  // One trade average over homes and shops together would fit neither.
  const mixed = mixesKinds(jobs.map((j) => j.buildingType));
  const usedTypes = [...new Set(all.map((j) => j.buildingType))].filter((t) => t !== NO_TYPE);
  const typeChoices = [...new Set([...BUILDING_TYPES, ...usedTypes])];
  const noSf = jobs.filter((j) => !j.squareFeet);
  const building = jobs.filter((j) => UNDER_WAY.includes(j.status));
  const notStarted = jobs.filter((j) => j.status !== "done" && !UNDER_WAY.includes(j.status));

  const query = new URLSearchParams();
  if (typeFilter) query.set("type", typeFilter);
  if (expected) query.set("expected", "1");
  if (narrowed) for (const j of jobs) query.append("jobs", j.id);
  const back = `/cost-history${query.size ? `?${query}` : ""}`;

  const groupsShown = JOB_COST_TYPES.filter((g) => jobs.some((j) => j.byType[g]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Cost history</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            What your jobs really cost, per square foot, by cost type and by trade. Use it to price the next job.
          </p>
        </div>
        <div className="row">
          <a className="btn" href={`/exports/cost-history${query.size ? `?${query}` : ""}`}>
            Download for Excel
          </a>
          <Link className="btn" href="/ballpark">
            Ballpark a building
          </Link>
          <Link className="btn" href="/bid-helper">
            Bid helper
          </Link>
        </div>
      </div>
      {sp.error ? <p className="error">{sp.error}</p> : null}
      {sp.saved ? <p className="success">Saved.</p> : null}

      <form className="card stack" method="get">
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
                  <a href="#facts">Building type and size</a> below.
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

          <h2>Average by building type</h2>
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

          <h2>Jobs side by side</h2>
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
                      {j.buildingType === NO_TYPE ? <a href="#facts">Add</a> : j.buildingType}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Status</td>
                  {jobs.map((j) => (
                    <td key={j.id} className="right small">
                      {STATUS_WORD[j.status] ?? j.status}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Square feet</td>
                  {jobs.map((j) => (
                    <td key={j.id} className="right">
                      {j.squareFeet ? j.squareFeet.toLocaleString("en-US") : <a href="#facts">Add</a>}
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

          <h2>By trade</h2>
          <p className="muted small" style={{ marginTop: 0 }}>
            Hard and soft costs only, grouped by trade. The average leaves out jobs that didn&apos;t have that trade, so one job
            without a well doesn&apos;t pull the well price down.
            {mixed ? " These jobs are different kinds of building, so there is no average. Pick one building type above to see it." : ""}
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
                  {mixed ? null : (
                    <>
                      <th className="right">Average</th>
                      <th className="right">Low to high</th>
                    </>
                  )}
                </tr>
              </thead>
              {TRADE_SECTIONS.map((section) => {
                const rows = trades.filter((t) => t.section === section);
                if (!rows.length) return null;
                const sectionTotal = (j: JobSummary) => rows.reduce((s, t) => s + (t.perJob.get(j.id) ?? 0), 0);
                return (
                  <tbody key={section}>
                    <tr>
                      <th colSpan={jobs.length + (mixed ? 1 : 3)} style={{ textAlign: "left" }}>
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
                        {mixed ? null : (
                          <>
                            <td className="right">
                              {t.perSf === null ? (
                                <span className="small muted">needs sq ft</span>
                              ) : (
                                <strong>{sfText(t.perSf)}</strong>
                              )}
                              {jobs.length > 1 ? (
                                <div className="small muted">
                                  {t.jobsWithIt} of {jobs.length} jobs
                                </div>
                              ) : null}
                            </td>
                            <td className="right small muted">
                              {t.low !== null && t.high !== null && t.low !== t.high ? `${money(t.low)} to ${money(t.high)}` : ""}
                            </td>
                          </>
                        )}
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
                        {mixed ? null : <td colSpan={2} />}
                      </tr>
                    ) : null}
                  </tbody>
                );
              })}
            </table>
          </div>
        </>
      )}

      <h2 id="facts">Building type and size</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        Optional. Square feet is only needed for $/sf; jobs without it still show their dollars. Type any building type that
        isn&apos;t on the list.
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
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
