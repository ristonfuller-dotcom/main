import Link from "next/link";
import { answered, ballpark, closestJobs, COUNTED } from "@/lib/ballpark";
import { loadBallpark } from "@/lib/ballpark-load";
import { roughDollars, wholeDollars } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Ballpark a building" };

export default async function BallparkPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const sp = await searchParams;
  const { buildings, past } = await loadBallpark(await createClient());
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
                const r = ballpark(b.facts, past.filter((p) => from.includes(p.job)));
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
    </>
  );
}
