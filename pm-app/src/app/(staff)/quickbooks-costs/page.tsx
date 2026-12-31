import Link from "next/link";
import { FreshQuickBooksCosts } from "@/components/FreshQuickBooksCosts";
import { getProfile } from "@/lib/auth";
import { date, money } from "@/lib/format";
import { qboLink } from "@/lib/qbo-costs";
import { readQboNote } from "@/lib/qbo-note";
import { createClient } from "@/lib/supabase/server";
import { readQuickBooksCosts, setNotJobCost } from "../settings/qbo-actions";

export const metadata = { title: "QuickBooks costs" };

type Loose = { qbo_key: string; entry_date: string | null; vendor: string | null; account: string | null; description: string | null; amount: number; qbo_job: string | null; not_job_cost: boolean };
type Row = { id: string; qbo_key: string; project_id: string; entry_date: string | null; vendor: string | null; category: string | null; description: string | null; amount: number };

/** Costs recorded in QuickBooks: the ones that still need a job, and the latest that landed on one. */
export default async function QuickBooksCostsPage({ searchParams }: { searchParams: Promise<{ added?: string; removed?: string }> }) {
  const { added, removed } = await searchParams;
  const supabase = await createClient();
  const isOwner = (await getProfile())?.role === "owner";
  const [{ data: status }, { data: looseRows, error }, { data: rows }, { data: jobs }, note] = await Promise.all([
    supabase.rpc("qbo_status"),
    supabase.from("qbo_loose_costs").select("*").order("entry_date", { ascending: false }),
    supabase.from("cost_entries").select("id, qbo_key, project_id, entry_date, vendor, category, description, amount").eq("source", "quickbooks").order("entry_date", { ascending: false }).limit(50),
    supabase.from("projects").select("id, name"),
    isOwner ? readQboNote() : Promise.resolve({} as { error?: string }),
  ]);
  const st = (status ?? {}) as { connected?: boolean; costs_from?: string | null };
  const loose = (looseRows ?? []) as Loose[];
  const need = loose.filter((l) => !l.not_job_cost);
  const office = loose.filter((l) => l.not_job_cost);
  const recent = (rows ?? []) as Row[];
  const jobName = new Map((jobs ?? []).map((j) => [j.id as string, j.name as string]));
  const names = new Set([...jobName.values()].map((n) => n.trim().slice(0, 100).toLowerCase()));

  return (
    <>
      <h1>QuickBooks costs</h1>
      <p className="muted">Card charges, checks and bills entered in QuickBooks land on the job they&apos;re tagged to. Bills sent from here are already on the job, so they aren&apos;t counted again.</p>
      {note.error && <p className="error">{note.error}</p>}
      {error && <p className="error">Couldn&apos;t load these costs. Reload to try again.</p>}
      {added && <p className="success">Checked QuickBooks. {added} new cost(s){removed && removed !== "0" ? `, ${removed} removed or changed job there` : ""}.</p>}
      {!st.connected || !st.costs_from ? (
        <p className="notice">
          Off. {st.connected ? <>The owner picks the first day to bring in costs from in <Link href="/settings#quickbooks">Settings</Link>.</> : "QuickBooks isn't connected yet."}
        </p>
      ) : (
        <>
          <FreshQuickBooksCosts />
          {isOwner && <form action={readQuickBooksCosts} style={{ marginBottom: "1rem" }}><button className="btn primary">Check QuickBooks now</button></form>}
        </>
      )}

      <section className="card table-wrap">
        <h2>Needs a job ({need.length})</h2>
        {need.length === 0 ? (
          <p className="muted">Nothing waiting.</p>
        ) : (
          <>
            <p className="small muted">These aren&apos;t in any job&apos;s cost yet. Open each one in QuickBooks and pick the job as the customer, or say it isn&apos;t a job cost.</p>
            <table>
              <thead><tr><th>Date</th><th>Vendor</th><th>Account</th><th>What it was for</th><th className="num">Amount</th><th /></tr></thead>
              <tbody>
                {need.map((l) => (
                  <tr key={l.qbo_key}>
                    <td className="nowrap">{date(l.entry_date)}</td>
                    <td>{l.vendor ?? "—"}</td>
                    <td className="small">{l.account}</td>
                    <td className="small">
                      {l.description}
                      {l.qbo_job && (
                        <div className="muted">
                          {names.has(l.qbo_job.toLowerCase()) ? `More than one job here is named "${l.qbo_job}".` : `Tagged "${l.qbo_job}" there, which isn't a job here.`}
                        </div>
                      )}
                    </td>
                    <td className="num">{money(l.amount)}</td>
                    <td className="nowrap">
                      <div className="row">
                        <a className="btn small" href={qboLink(l.qbo_key)} target="_blank" rel="noreferrer">Open in QuickBooks</a>
                        <form action={setNotJobCost}><input type="hidden" name="key" value={l.qbo_key} /><button className="btn small">Not a job cost</button></form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="card table-wrap">
        <h2>Latest on jobs</h2>
        {recent.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <table>
            <thead><tr><th>Date</th><th>Job</th><th>Vendor</th><th>Category</th><th>What it was for</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{date(r.entry_date)}</td>
                  <td><Link href={`/projects/${r.project_id}/budget`}>{jobName.get(r.project_id)}</Link></td>
                  <td>{r.vendor ?? "—"}</td>
                  <td className="small">{r.category}</td>
                  <td className="small">{r.description}</td>
                  <td className="num">{money(r.amount)}</td>
                  <td><a className="small" href={qboLink(r.qbo_key)} target="_blank" rel="noreferrer">Open</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {office.length > 0 && (
        <details className="card">
          <summary>Not job costs ({office.length})</summary>
          <div className="table-wrap">
            <table>
              <tbody>
                {office.map((l) => (
                  <tr key={l.qbo_key}>
                    <td className="nowrap">{date(l.entry_date)}</td>
                    <td>{l.vendor ?? "—"}</td>
                    <td className="small">{l.account}</td>
                    <td className="num">{money(l.amount)}</td>
                    <td><form action={setNotJobCost}><input type="hidden" name="key" value={l.qbo_key} /><input type="hidden" name="undo" value="1" /><button className="btn small">It is a job cost</button></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}
