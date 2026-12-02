import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { SCOPE_BADGE, SCOPE_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { SubInvoiceTable } from "@/components/SubInvoiceTable";
import { docsForInvoices } from "@/lib/files";
import { addSubcontract, saveScope } from "../../../subs/actions";
import { ProjectTabs } from "../ProjectTabs";

export const metadata = { title: "Subs and scopes" };

type Scope = { id: string; title: string; status: string; bid_due: string | null; budget_line_id: string | null };

export default async function ScopesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, number").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: scopes }, { data: lines }, { data: subs }, { data: contracts }, { data: invoices }] = await Promise.all([
    supabase.from("scopes").select("id, title, status, bid_due, budget_line_id").eq("project_id", id).order("created_at"),
    supabase.from("budget_lines").select("id, name, category, budgeted_cost").eq("project_id", id).order("sort"),
    supabase.from("subs").select("id, name, trade").order("name"),
    supabase.from("subcontracts").select("*").eq("project_id", id).order("created_at"),
    supabase.from("sub_invoices").select("*").eq("project_id", id).order("invoice_date", { ascending: false }),
  ]);
  const scopeList = (scopes ?? []) as Scope[];
  const scopeIds = scopeList.map((s) => s.id);
  const { data: bids } = scopeIds.length
    ? await supabase.from("sub_bids").select("scope_id, amount, status").in("scope_id", scopeIds)
    : { data: [] as { scope_id: string; amount: number; status: string }[] };
  const lineName = new Map((lines ?? []).map((l) => [l.id as string, ((l.category as string) || (l.name as string))]));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const docs = await docsForInvoices(supabase, inv.map((i) => i.id));
  const contractTitle = new Map(cs.map((c) => [c.id, c.title]));
  const back = `/projects/${id}/scopes`;

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link>
      </div>
      <div className="page-head">
        <h1>Subs and scopes</h1>
      </div>
      <ProjectTabs id={id} active="scopes" />
      {error && <p className="error">{error}</p>}

      <h2>Scopes of work</h2>
      <section className="card table-wrap">
        {scopeList.length === 0 ? (
          <p className="muted">
            No scopes yet. A scope is one package of work you want a sub to price, like &quot;Rough and finish
            plumbing&quot;. Add one below, invite subs, and compare their bids.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Scope</th>
                <th>Budget line</th>
                <th>Bids due</th>
                <th className="right">Budget</th>
                <th className="right">Bids</th>
                <th className="right">Low bid</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {scopeList.map((s) => {
                const b = (bids ?? []).filter((x) => x.scope_id === s.id && x.status !== "withdrawn");
                const low = b.length ? Math.min(...b.map((x) => Number(x.amount))) : null;
                const budget = (lines ?? []).find((l) => l.id === s.budget_line_id)?.budgeted_cost;
                return (
                  <tr key={s.id}>
                    <td><Link href={`${back}/${s.id}`}>{s.title}</Link></td>
                    <td>{s.budget_line_id ? lineName.get(s.budget_line_id) : "—"}</td>
                    <td className="nowrap">{date(s.bid_due)}</td>
                    <td className="right">{budget != null ? money(budget as number) : "—"}</td>
                    <td className="right">{b.length}</td>
                    <td className="right">{low != null ? money(low) : "—"}</td>
                    <td><span className={`badge ${SCOPE_BADGE[s.status]}`}>{SCOPE_STATUS_LABEL[s.status]}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <form action={saveScope} className="card stack">
        <h2 style={{ margin: 0 }}>Add a scope of work</h2>
        <input type="hidden" name="project_id" value={id} />
        <div className="form-grid">
          <label>Name<input name="title" required placeholder="e.g. Rough and finish plumbing" /></label>
          <label>
            Budget line
            <select name="budget_line_id" defaultValue="">
              <option value="">None</option>
              {(lines ?? []).map((l) => (
                <option key={l.id as string} value={l.id as string}>{lineName.get(l.id as string)}</option>
              ))}
            </select>
          </label>
          <label>Bids due<input name="bid_due" type="date" /></label>
          <label className="wide">
            What&apos;s included
            <textarea name="description" placeholder="Work, materials, exclusions, schedule. Subs see this." />
          </label>
        </div>
        <div><button className="btn primary">Add scope</button></div>
      </form>

      <h2>Sub contracts on this job</h2>
      <section className="card table-wrap">
        {cs.length === 0 ? (
          <p className="muted">None yet. Awarding a bid creates one.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Sub</th>
                <th>Work</th>
                <th>Budget line</th>
                <th className="right">Contract</th>
                <th className="right">Billed</th>
                <th className="right">Paid</th>
                <th className="right">Left</th>
              </tr>
            </thead>
            <tbody>
              {cs.map((c) => {
                const l = ledger([c], inv.filter((i) => i.subcontract_id === c.id));
                return (
                  <tr key={c.id}>
                    <td><Link href={`/subs/${c.sub_id}`}>{subName.get(c.sub_id)}</Link></td>
                    <td>{c.title}</td>
                    <td>{c.budget_line_id ? lineName.get(c.budget_line_id) : "—"}</td>
                    <td className="right">{money(l.contract)}</td>
                    <td className="right">{money(l.billed)}</td>
                    <td className="right">{money(l.paid)}</td>
                    <td className="right">{money(l.remaining)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <details style={{ marginTop: "0.75rem" }}>
          <summary className="small">Add a contract without bidding</summary>
          <form action={addSubcontract} className="row" style={{ marginTop: "0.5rem" }}>
            <input type="hidden" name="project_id" value={id} />
            <select name="sub_id" aria-label="Sub" required defaultValue="">
              <option value="" disabled>Sub…</option>
              {(subs ?? []).map((s) => (
                <option key={s.id as string} value={s.id as string}>{s.name as string}</option>
              ))}
            </select>
            <input name="title" placeholder="Work" required />
            <select name="budget_line_id" aria-label="Budget line" defaultValue="">
              <option value="">No budget line</option>
              {(lines ?? []).map((l) => (
                <option key={l.id as string} value={l.id as string}>{lineName.get(l.id as string)}</option>
              ))}
            </select>
            <input name="amount" inputMode="decimal" placeholder="Amount" required style={{ width: 120 }} />
            <button className="btn">Add contract</button>
          </form>
        </details>
      </section>

      <h2>Sub invoices on this job</h2>
      <section className="card">
        <SubInvoiceTable
          invoices={inv.map((i) => ({ ...i, subName: subName.get(i.sub_id), contractTitle: contractTitle.get(i.subcontract_id) }))}
          back={back}
          docs={docs}
          bulk
          showSub
        />
      </section>
    </>
  );
}
