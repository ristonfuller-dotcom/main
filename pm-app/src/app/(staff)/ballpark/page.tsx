import Link from "next/link";
import { answered, ballpark, closestJobs, COUNTED, QUESTIONS, quotePerSf } from "@/lib/ballpark";
import { loadBallpark } from "@/lib/ballpark-load";
import { date, roughDollars, wholeDollars } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { saveCounterQuote } from "./actions";

export const metadata = { title: "Ballpark a building" };

const materials = QUESTIONS.flatMap((q) => (q.key === "counter_top" && q.kind === "choice" ? q.options : []));

export default async function BallparkPage({ searchParams }: { searchParams: Promise<{ deleted?: string; quote?: string; error?: string }> }) {
  const sp = await searchParams;
  const { buildings, past, quote } = await loadBallpark(await createClient());
  const pastIds = new Set(past.map((p) => p.job.id));
  const ideas = buildings.filter((b) => !b.projectId || !pastIds.has(b.projectId));
  const jobs = past.map((p) => p.job);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Ballpark a building</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            Answer a few questions about a building and see roughly what it would cost, from what your past jobs really cost.
          </p>
        </div>
        <Link className="btn primary" href="/ballpark/new">
          Add a building
        </Link>
      </div>
      {sp.deleted ? <p className="success">Deleted.</p> : null}
      {sp.quote ? <p className="success">Countertop price saved.</p> : null}
      {sp.error ? <p className="error">{sp.error}</p> : null}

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
                const from = closestJobs(jobs, b.facts.building_type).jobs;
                const r = ballpark(b.facts, past.filter((p) => from.includes(p.job)), 0, quote);
                return (
                  <tr key={b.id}>
                    <td>
                      <Link href={`/ballpark/${b.id}`}>{b.name}</Link>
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
        <p className="card">No buildings yet. Press Add a building to ballpark your first one.</p>
      )}

      <h2>Past jobs it prices from</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        Answer the same questions for these. Until then, a new building is mostly priced by square feet, because the app can&apos;t
        tell how many bathrooms or feet of countertop those dollars bought.
      </p>
      {past.length ? (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Job</th>
                <th className="right">Square feet</th>
                <th>Questions answered</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {past.map(({ job, facts }) => {
                const own = buildings.find((b) => b.projectId === job.id);
                return (
                  <tr key={job.id}>
                    <td>
                      {job.name}
                      <div className="small muted">{job.buildingType}</div>
                    </td>
                    <td className="right">{job.squareFeet?.toLocaleString("en-US")}</td>
                    <td>
                      {answered(facts)} of {COUNTED.length}
                    </td>
                    <td className="right">
                      <Link className={own ? "btn small" : "btn small primary"} href={own ? `/ballpark/${own.id}` : `/ballpark/new?job=${job.id}`}>
                        {own ? "Change answers" : "Answer questions"}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="card">
          No past job has both costs and square feet yet. Add square feet on the <Link href="/cost-history#facts">Cost history</Link> page.
        </p>
      )}

      <h2>Countertop price</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        {quote
          ? `${quote.supplier}${quote.quotedOn ? `, ${date(quote.quotedOn)}` : ""}: ${wholeDollars(quotePerSf(quote))} a sq ft of kitchen top${quote.sinkPrice ? `, plus ${wholeDollars(quote.sinkPrice)} a sink` : ""}. This is used instead of what past jobs paid for countertops.`
          : "Put in a supplier's quote for one kitchen and new buildings use it instead of what past jobs paid for countertops."}
      </p>
      <details className="card" open={!!sp.error}>
        <summary>{quote ? "Change the quote" : "Add a quote"}</summary>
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
              Price for one kitchen
              <input name="kitchen_price" inputMode="decimal" required defaultValue={quote?.kitchenPrice ?? ""} />
            </label>
            <label>
              Square feet of top in that kitchen, island included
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
    </>
  );
}
