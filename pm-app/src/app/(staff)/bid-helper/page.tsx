import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { loadBudget, tradePortions } from "@/lib/budget";
import { suggestBid, type PastJob } from "@/lib/bid-helper";
import { BUILDING_TYPES, mixesKinds, normalizeType, NO_TYPE, pricingGroup } from "@/lib/cost-history";
import { money } from "@/lib/format";
import { createProjectFromBid } from "./actions";
import { AiWriteUp } from "./AiWriteUp";
import { aiEnabled } from "@/lib/ai-writeup";

export const metadata = { title: "Bid helper" };

type SP = { sf?: string; units?: string; esc?: string; type?: string; was?: string; jobs?: string | string[]; error?: string };

const n = (v: string | undefined) => {
  const x = Number(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(x) && x > 0 ? x : 0;
};
const perSf = (v: number) => `${money(v)}/sf`;

export default async function BidHelperPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: projects } = await supabase
    .from("projects")
    .select("id, name, number, square_feet, units, project_type, use_for_pricing, pricing_basis")
    .order("created_at", { ascending: false });

  const candidates = (projects ?? []).filter((p) => p.use_for_pricing && Number(p.square_feet) > 0);
  const missingSf = (projects ?? []).filter((p) => p.use_for_pricing && !(Number(p.square_feet) > 0));
  const typeOf = (p: { project_type: unknown }) => normalizeType(p.project_type as string | null);
  const type = sp.type?.trim() ? normalizeType(sp.type) : "";
  // Ticks made for another job type don't carry over when the type changes.
  const chosen = sp.jobs && (sp.was === undefined || sp.was === (sp.type ?? "")) ? new Set([sp.jobs].flat()) : null;
  // Homes and commercial buildings don't price each other unless ticked by hand:
  // with a type, its own kind; without one, everything only when it is all one kind.
  const byDefault = type
    ? candidates.filter((p) => pricingGroup(typeOf(p)) === pricingGroup(type))
    : mixesKinds(candidates.map(typeOf))
      ? []
      : candidates;
  const picked = chosen ? candidates.filter((p) => chosen.has(p.id as string)) : byDefault;
  const pickedMix = mixesKinds([...picked.map(typeOf), ...(type && picked.length ? [type] : [])]);
  const typeChoices = [...new Set([...BUILDING_TYPES, ...candidates.map(typeOf), ...(type ? [type] : [])])].filter((t) => t !== NO_TYPE);

  const pastJobs: PastJob[] = await Promise.all(
    picked.map(async (p) => {
      const budget = await loadBudget(supabase, p.id as string);
      const basis = (p.pricing_basis as "actual" | "budget") ?? "actual";
      const byCategory = new Map<string, number>();
      for (const r of budget.rows) {
        // Bills split by trade count under each trade.
        const parts = basis === "actual" ? tradePortions(r, r.actual) : [{ label: r.label, amount: r.budget }];
        for (const p of parts) if (p.amount) byCategory.set(p.label, (byCategory.get(p.label) ?? 0) + p.amount);
      }
      return {
        id: p.id as string,
        name: p.name as string,
        squareFeet: Number(p.square_feet),
        units: p.units ? Number(p.units) : null,
        projectType: (p.project_type as string | null) ?? null,
        basis,
        byCategory,
      };
    }),
  );

  // The write-up goes to an AI, which may not be given numbers read from QuickBooks.
  const pickedIds = picked.map((p) => p.id as string);
  const fromQbo = picked.length
    ? await Promise.all([
        supabase.from("cost_entries").select("id").eq("source", "quickbooks").in("project_id", pickedIds).limit(1),
        supabase.from("budget_lines").select("id").eq("from_quickbooks", true).in("project_id", pickedIds).limit(1),
      ])
    : [];
  const noAi = fromQbo.some((r) => r.error || r.data?.length);

  const sf = n(sp.sf);
  const units = n(sp.units);
  const esc = Number(sp.esc ?? 0) || 0;
  const result = suggestBid(pastJobs, { squareFeet: sf || 1, units, escalationPct: esc });
  const query = new URLSearchParams(
    Object.entries({ sf: sp.sf ?? "", units: sp.units ?? "", esc: sp.esc ?? "", type: sp.type ?? "" }).filter(([, v]) => v),
  );
  for (const id of chosen ?? []) query.append("jobs", id);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bid helper</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            Price per square foot from your past jobs, by budget category, scaled to the next job.
          </p>
        </div>
        <Link className="btn" href="/ballpark">
          Ballpark from a questionnaire
        </Link>
      </div>
      {sp.error && <p className="error">{sp.error}</p>}

      {candidates.length === 0 ? (
        <div className="card stack">
          <p style={{ margin: 0 }}>
            No past jobs are set up for pricing yet. Open a finished job, click <strong>Add square feet</strong> under its
            name, fill it in and tick <strong>Use this job in the bid helper</strong>.
          </p>
          {missingSf.length > 0 && (
            <p className="muted small" style={{ margin: 0 }}>
              Ticked but missing square feet:{" "}
              {missingSf.map((p, i) => <span key={p.id as string}>{i ? ", " : ""}<a href={`/projects/${p.id}?edit=1#details`}>{p.name as string}</a></span>)}.
            </p>
          )}
        </div>
      ) : (
        <>
          <form className="card stack" method="get">
            <div className="form-grid">
              <label>
                New job square feet
                <input name="sf" inputMode="decimal" defaultValue={sp.sf ?? ""} placeholder="e.g. 4,800" />
              </label>
              <label>
                Units (optional)
                <input name="units" inputMode="numeric" defaultValue={sp.units ?? ""} />
              </label>
              <label>
                Price increase since those jobs, %
                <input name="esc" inputMode="decimal" defaultValue={sp.esc ?? ""} placeholder="e.g. 6" />
              </label>
              <label>
                Job type
                <select name="type" defaultValue={type}>
                  <option value="">Not picked</option>
                  {typeChoices.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <input type="hidden" name="was" value={type} />
            </div>
            <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
              <legend className="small muted">Compare against</legend>
              <div className="row">
                {candidates.map((p) => (
                  <label key={p.id as string} className="row small" style={{ flexDirection: "row", fontWeight: 400 }}>
                    <input
                      type="checkbox"
                      name="jobs"
                      value={p.id as string}
                      defaultChecked={picked.includes(p)}
                    />
                    {p.name as string}
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <button className="btn primary">Work it out</button>
            </div>
            {missingSf.length > 0 && (
              <p className="muted small" style={{ margin: 0 }}>
                Left out because square feet is blank: {missingSf.map((p) => p.name).join(", ")}.
              </p>
            )}
          </form>

          {pickedMix ? (
            <p className="notice">These jobs are different kinds of building, so the averages below mix them. Untick the ones that don&apos;t match.</p>
          ) : null}
          {!picked.length ? (
            <p className="notice">
              {type
                ? "No past job of this kind is set up for pricing. Homes and commercial buildings aren't mixed for you; tick a job above to use it anyway."
                : "Pick a job type above. Your past jobs include different kinds of building, and they aren't mixed for you."}
            </p>
          ) : (
            <>
          <h2>Past jobs</h2>
          <div className="card table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Numbers used</th>
                  <th className="right">Square feet</th>
                  <th className="right">Total</th>
                  <th className="right">Per sf</th>
                  <th className="right">Per unit</th>
                </tr>
              </thead>
              <tbody>
                {result.jobs.map((j) => (
                  <tr key={j.id}>
                    <td>
                      <Link href={`/projects/${j.id}/budget`}>{j.name}</Link>
                    </td>
                    <td>{j.basis === "actual" ? "Actual costs" : "Budget"}</td>
                    <td className="right">{j.squareFeet.toLocaleString("en-US")}</td>
                    <td className="right">{money(j.total)}</td>
                    <td className="right">{perSf(j.perSf)}</td>
                    <td className="right">{j.perUnit ? money(j.perUnit) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Breakdown {sf ? `for ${sf.toLocaleString("en-US")} sf` : "per square foot"}</h2>
          {!sf && <p className="notice">Enter the new job&apos;s square feet above to see dollar amounts.</p>}
          {sf > 0 && (
            <div className="stats" style={{ marginBottom: "1rem" }}>
              <div className="stat">
                <div className="label">Suggested budget</div>
                <div className="value">{money(result.total)}</div>
              </div>
              <div className="stat">
                <div className="label">Per square foot</div>
                <div className="value">{perSf(result.avgPerSf)}</div>
              </div>
              {result.perUnit && (
                <div className="stat">
                  <div className="label">Per unit</div>
                  <div className="value">{money(result.perUnit)}</div>
                </div>
              )}
              {esc !== 0 && (
                <div className="stat">
                  <div className="label">Includes increase</div>
                  <div className="value">{esc}%</div>
                </div>
              )}
            </div>
          )}
          <div className="card table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Category</th>
                  {result.jobs.map((j) => (
                    <th key={j.id} className="right">
                      {j.name}
                    </th>
                  ))}
                  <th className="right">Average</th>
                  <th className="right">Low – high</th>
                  {sf > 0 && <th className="right">Suggested</th>}
                </tr>
              </thead>
              <tbody>
                {result.categories.map((c) => (
                  <tr key={c.category}>
                    <td>
                      {c.category}
                      {c.jobsWithIt < result.jobs.length && (
                        <span className="muted small"> (on {c.jobsWithIt} of {result.jobs.length} jobs)</span>
                      )}
                    </td>
                    {result.jobs.map((j) => (
                      <td key={j.id} className="right">
                        {c.perJob.has(j.id) ? perSf(c.perJob.get(j.id)!) : "—"}
                      </td>
                    ))}
                    <td className="right">{perSf(c.avg)}</td>
                    <td className="right nowrap">
                      {c.jobsWithIt > 1 ? `${money(c.min)} – ${money(c.max)}` : "—"}
                    </td>
                    {sf > 0 && <td className="right">{money(c.suggested)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Costs filed under &quot;Uncategorized&quot; are left out. Sort them on each job&apos;s Budget page to make
            these numbers better.
          </p>

          {noAi && sf > 0 && <p className="small muted">No AI write-up here: these jobs have costs from QuickBooks, which can&apos;t be shared with the AI.</p>}
          {!noAi && sf > 0 && result.categories.length > 0 && (
            <AiWriteUp
              enabled={aiEnabled()}
              input={JSON.stringify({
                squareFeet: sf,
                units: units || null,
                jobType: sp.type || null,
                escalationPct: esc,
                notes: "",
                jobs: result.jobs.map(({ name, squareFeet, total, perSf, basis }) => ({ name, squareFeet, total, perSf, basis })),
                categories: result.categories.map(({ category, avg, min, max, jobsWithIt, suggested }) => ({ category, avg, min, max, jobsWithIt, suggested })),
                total: result.total,
              })}
            />
          )}

          {sf > 0 && result.categories.length > 0 && (
            <form action={createProjectFromBid} className="card stack">
              <h2 style={{ margin: 0 }}>Start a job with this budget</h2>
              <input type="hidden" name="query" value={query.toString()} />
              <input
                type="hidden"
                name="lines"
                value={JSON.stringify(result.categories.map((c) => ({ category: c.category, amount: c.suggested })))}
              />
              <input type="hidden" name="square_feet" value={sf} />
              <input type="hidden" name="from_quickbooks" value={noAi ? "yes" : "no"} />
              <input type="hidden" name="units" value={units} />
              <input type="hidden" name="project_type" value={sp.type ?? ""} />
              <div className="form-grid">
                <label>
                  Job name
                  <input name="name" required placeholder="e.g. Harbor View Phase 2" />
                </label>
              </div>
              <p className="muted small" style={{ margin: 0 }}>
                Creates a job in Bidding with one budget line per category above. You can edit every line after.
              </p>
              <div>
                <button className="btn primary">Create job</button>
              </div>
            </form>
          )}
            </>
          )}
        </>
      )}
    </>
  );
}
