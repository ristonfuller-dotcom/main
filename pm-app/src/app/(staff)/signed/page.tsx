import Link from "next/link";
import { date, money, todayLocal } from "@/lib/format";
import { loadSigned, signedFilter } from "@/lib/signed-papers";
import { waiversToSign, type SubInvoice } from "@/lib/subs";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Signed papers" };

/** Every signed paper in one place, by job and sub, with one download. */
export default async function SignedPage({ searchParams }: { searchParams: Promise<{ job?: string; sub?: string }> }) {
  const f = signedFilter(await searchParams);
  const supabase = await createClient();
  let open = supabase.from("sub_invoices").select("*").neq("status", "rejected").neq("waiver_status", "unconditional").order("invoice_date");
  if (f.job) open = open.eq("project_id", f.job);
  if (f.sub) open = open.eq("sub_id", f.sub);
  const [sections, { data: jobs }, { data: subs }, { data: bills }] = await Promise.all([
    loadSigned(supabase, f),
    supabase.from("projects").select("id, name").order("name"),
    supabase.from("subs").select("id, name").order("name"),
    open,
  ]);
  const jobName = new Map((jobs ?? []).map((j) => [j.id as string, j.name as string]));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const missing = waiversToSign((bills ?? []) as SubInvoice[], todayLocal());
  const total = sections.reduce((n, s) => n + s.papers.length, 0);
  const query = new URLSearchParams(Object.entries(f).filter((e): e is [string, string] => !!e[1])).toString();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Signed papers</h1>
          <div className="small muted">Every signed paper stays here for good. Ones that no longer count are marked void.</div>
        </div>
        {total > 0 && <a className="btn primary" href={`/exports/signed${query ? `?${query}` : ""}`}>Download all ({total})</a>}
      </div>
      <form className="row" style={{ marginBottom: "1rem", alignItems: "flex-end" }}>
        <label>Job
          <select name="job" defaultValue={f.job ?? ""}>
            <option value="">All jobs</option>
            {(jobs ?? []).map((j) => <option key={j.id as string} value={j.id as string}>{j.name as string}</option>)}
          </select>
        </label>
        <label>Sub
          <select name="sub" defaultValue={f.sub ?? ""}>
            <option value="">All subs</option>
            {(subs ?? []).map((s) => <option key={s.id as string} value={s.id as string}>{s.name as string}</option>)}
          </select>
        </label>
        <button className="btn">Show</button>
        {query && <Link href="/signed">Clear</Link>}
      </form>

      {missing.length > 0 && (
        <section className="card" id="missing">
          <h2 style={{ marginTop: 0 }}>Still needed ({missing.length})</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Sub</th><th>Job</th><th>Invoice</th><th>Waiver</th><th>Waiting on</th></tr></thead>
              <tbody>
                {missing.map(({ i, kind, due, lands }) => (
                  <tr key={i.id}>
                    <td>{subName.get(i.sub_id)}</td>
                    <td>{jobName.get(i.project_id)}</td>
                    <td>{i.is_retainage_release ? "Retainage" : `#${i.invoice_no ?? "?"}`}, {money(Number(i.amount) - Number(i.retainage_held ?? 0))}</td>
                    <td>{kind === "conditional" ? "Conditional" : "Unconditional"}{i.is_final ? ", final payment" : ""}</td>
                    <td className="small">{due ? "The sub to sign" : `The money to clear, ${date(lands)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {total === 0 && <section className="card"><p className="muted" style={{ margin: 0 }}>Nothing signed yet{query ? " for this pick" : ""}. Contracts, change orders and waivers show up here once they&apos;re signed.</p></section>}
      {sections.filter((s) => s.papers.length > 0).map((s) => (
        <section className="card" key={s.section}>
          <h2 style={{ marginTop: 0 }}>{s.section} ({s.papers.length})</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Signed</th><th>Who</th><th>Job</th><th>Paper</th><th className="right">Amount</th></tr></thead>
              <tbody>
                {s.papers.map((p) => (
                  <tr key={p.id} className={p.voidReason ? "muted" : undefined}>
                    <td className="nowrap">{date(p.signedOn)}</td>
                    <td>{p.who}{p.signedBy ? <div className="small muted">{p.signedBy}</div> : null}</td>
                    <td>{jobName.get(p.projectId)}</td>
                    <td>
                      <a href={p.href} target="_blank" rel="noopener noreferrer">{p.title}</a>
                      {p.voidReason ? <div className="small"><span className="badge declined">Void</span> {p.voidReason}</div> : null}
                      {p.note ? <div className="small">{p.note}</div> : null}
                    </td>
                    <td className="right">{p.amount == null ? "" : money(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}
