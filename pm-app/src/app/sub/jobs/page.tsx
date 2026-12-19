import Link from "next/link";
import { date, money } from "@/lib/format";
import { ledger, needsSignature } from "@/lib/subs";
import { loadPortal } from "@/lib/sub-portal";

export const metadata = { title: "Jobs" };

/** One card per job: each contract with its money, and this sub's next dates there. */
export default async function SubJobsPage() {
  const p = await loadPortal();
  const byJob = new Map<string, typeof p.contracts>();
  for (const c of p.contracts) byJob.set(c.project_id, [...(byJob.get(c.project_id) ?? []), c]);
  // Jobs with a contract to sign come first.
  const jobs = [...byJob.entries()].sort(([, a], [, b]) => Number(b.some(needsSignature)) - Number(a.some(needsSignature)));
  return (
    <>
      <h1>Jobs</h1>
      <p className="muted" style={{ marginTop: 0 }}>Every job you have a contract on. Open a contract to read it, see its invoices or send a new one.</p>
      {jobs.length === 0 ? (
        <section className="card"><p className="muted" style={{ margin: 0 }}>No contracts yet. When you win a bid, your contract shows up here to sign.</p></section>
      ) : (
        jobs.map(([jobId, cs]) => {
          const next = p.tasks.filter((t) => t.project_id === jobId && t.end_date && t.end_date >= p.today).slice(0, 2);
          return (
            <section key={jobId} className="card stack">
              <h2 style={{ margin: 0 }}>{p.jobName.get(jobId) ?? "Job"}</h2>
              {next.length > 0 && (
                <div className="small">
                  Your dates:{" "}
                  {next.map((t, n) => (
                    <span key={t.id}>
                      {n > 0 ? " · " : ""}
                      <strong>{t.name}</strong> {date(t.start_date)} to {date(t.end_date)}
                    </span>
                  ))}{" "}
                  <Link href="/sub/schedule">Schedule</Link>
                </div>
              )}
              <ul className="item-cards">
                {cs.map((c) => {
                  const l = ledger([c], p.invOf(c));
                  const unsigned = needsSignature(c);
                  const pct = l.contract > 0 ? Math.min(100, Math.round((l.billed / l.contract) * 100)) : 0;
                  return (
                    <li key={c.id} className={`card inner${unsigned ? " to-sign" : ""}`}>
                      <div className="item-head">
                        <Link href={`/sub/contracts/${c.id}`} className="item-title">{c.title}</Link>
                        {unsigned ? <span className="badge lost">Sign it</span> : <span className="badge signed">Signed</span>}
                      </div>
                      <div className="item-facts small">
                        <span>Contract <strong>{money(l.contract)}</strong></span>
                        <span>Billed <strong>{money(l.billed)}</strong></span>
                        <span>Paid <strong>{money(l.paid)}</strong></span>
                        <span>Left <strong>{money(l.remaining)}</strong></span>
                      </div>
                      <div className="bill-bar" aria-label={`${pct}% billed`}><span style={{ width: `${pct}%` }} /></div>
                      <div>
                        <Link className={`btn${unsigned ? " primary" : ""}`} href={`/sub/contracts/${c.id}${unsigned ? "#sign" : ""}`}>
                          {unsigned ? "Read and sign" : "Open contract"}
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
    </>
  );
}
