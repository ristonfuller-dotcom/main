import Link from "next/link";
import { requireSub } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { sendInvoice, sendPaperwork, setMyTodoDone } from "./actions";
import { docsForInvoices } from "@/lib/files";
import { DocLinks } from "@/components/DocLinks";
import { BID_STATUS_LABEL, INVOICE_BADGE, INVOICE_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";

export const metadata = { title: "My work" };

export default async function SubHome({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string; paperwork?: string }> }) {
  const { error, sent, paperwork } = await searchParams;
  const me = await requireSub();
  const supabase = await createClient();
  // Row-level security limits every query here to this sub's own rows.
  const [{ data: scopes }, { data: bids }, { data: contracts }, { data: invoices }, { data: jobs }] = await Promise.all([
    supabase.from("scopes").select("id, project_id, title, bid_due, status").order("bid_due"),
    supabase.from("sub_bids").select("scope_id, amount, status"),
    supabase.from("subcontracts").select("*").order("created_at"),
    supabase.from("sub_invoices").select("*").order("invoice_date", { ascending: false }),
    supabase.rpc("sub_projects"),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const [{ data: taskRows }, { data: todoRows }] = await Promise.all([
    supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, status").neq("status", "done").order("start_date"),
    supabase.from("todos").select("id, project_id, kind, title, location, due_date, done_at").order("created_at"),
  ]);
  const { data: myDocs } = await supabase.from("documents").select("id, file_name").eq("sub_id", me.sub_id).order("created_at", { ascending: false });
  const myTasks = (taskRows ?? []) as { id: string; project_id: string; name: string; start_date: string; end_date: string; status: string }[];
  const myTodos = ((todoRows ?? []) as { id: string; project_id: string; kind: string; title: string; location: string | null; due_date: string | null; done_at: string | null }[])
    .filter((t) => !t.done_at);
  const jobName = new Map(((jobs as { id: string; name: string }[] | null) ?? []).map((j) => [j.id, j.name]));
  const myBid = new Map((bids ?? []).map((b) => [b.scope_id as string, b]));
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const total = ledger(cs, inv);
  const docs = await docsForInvoices(supabase, inv.slice(0, 10).map((i) => i.id));
  const open = cs.filter((c) => ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining > 0);
  const openScopes = (scopes ?? []).filter((s) => s.status === "bidding" || myBid.has(s.id as string));

  return (
    <>
      <h1>My work</h1>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Invoice sent. You&apos;ll see it change to Approved, then Paid.</p>}
      {open.length > 0 && (
        <form action={sendInvoice} className="card stack">
          <h2 style={{ margin: 0 }}>Send an invoice</h2>
          <input type="hidden" name="back" value="home" />
          <div className="form-grid">
            <label className="wide">
              Job and contract
              <select name="subcontract_id" required defaultValue={open.length === 1 ? open[0].id : ""}>
                {open.length > 1 && <option value="" disabled>Pick one…</option>}
                {open.map((c) => (
                  <option key={c.id} value={c.id}>
                    {jobName.get(c.project_id)}: {c.title} (left {money(ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining)})
                  </option>
                ))}
              </select>
            </label>
            <label>Invoice #<input name="invoice_no" /></label>
            <label>Date<input name="invoice_date" type="date" /></label>
            <label>Amount<input name="amount" inputMode="decimal" required /></label>
            <label className="wide">What it covers<input name="description" placeholder="e.g. Rough-in complete" /></label>
            <label className="wide">Your invoice (PDF or photo)<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required /></label>
            <label className="wide">Lien waiver for this invoice (if you have it)<input name="waiver" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
          </div>
          <div><button className="btn primary">Send invoice</button></div>
        </form>
      )}
      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(total.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(total.billed)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(total.paid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(total.remaining)}</div></div>
      </div>

      {myTasks.length > 0 && (
        <>
          <h2>My schedule</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Job</th><th>Work</th><th>Start</th><th>End</th></tr></thead>
              <tbody>
                {myTasks.map((t) => (
                  <tr key={t.id}>
                    <td>{jobName.get(t.project_id)}</td>
                    <td>{t.name}{t.start_date <= today && t.end_date >= today ? <span className="badge active" style={{ marginLeft: 6 }}>Now</span> : null}</td>
                    <td className="nowrap">{date(t.start_date)}</td>
                    <td className="nowrap">{date(t.end_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      {myTodos.length > 0 && (
        <>
          <h2>My punch list and to-dos</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Job</th><th>Item</th><th>Where</th><th>Due</th><th></th></tr></thead>
              <tbody>
                {myTodos.map((t) => (
                  <tr key={t.id}>
                    <td>{jobName.get(t.project_id)}</td>
                    <td>{t.title}{t.kind === "punch" ? <span className="small muted"> (punch)</span> : null}</td>
                    <td className="small">{t.location ?? ""}</td>
                    <td className={`nowrap${t.due_date && t.due_date < today ? " error" : ""}`}>{date(t.due_date)}</td>
                    <td>
                      <form action={setMyTodoDone}>
                        <input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value="1" />
                        <button className="btn small primary">Done</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      <details className="card">
        <summary>My paperwork (insurance certificate, W-9)</summary>
        {paperwork && <p className="success">Thanks, we got it.</p>}
        <p className="small muted">Send a new insurance certificate whenever yours renews, so we can keep paying you without holdups.</p>
        <form action={sendPaperwork} className="row">
          <select name="kind" aria-label="What it is" defaultValue="insurance">
            <option value="insurance">Insurance certificate</option>
            <option value="w9">W-9</option>
          </select>
          <input type="file" name="file" accept="application/pdf,image/jpeg,image/png" required aria-label="File" />
          <button className="btn">Send</button>
        </form>
        {(myDocs ?? []).length > 0 && (
          <div className="small" style={{ marginTop: 6 }}>
            {(myDocs ?? []).map((d) => <a key={d.id as string} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 {d.file_name as string}</a>)}
          </div>
        )}
      </details>

      <h2>Asked to bid</h2>
      <section className="card table-wrap">
        {openScopes.length === 0 ? (
          <p className="muted">Nothing to bid on right now.</p>
        ) : (
          <table>
            <thead><tr><th>Job</th><th>Scope</th><th>Bids due</th><th className="right">Your price</th><th>Status</th></tr></thead>
            <tbody>
              {openScopes.map((s) => {
                const b = myBid.get(s.id as string);
                return (
                  <tr key={s.id as string}>
                    <td>{jobName.get(s.project_id as string)}</td>
                    <td><Link href={`/sub/scopes/${s.id}`}>{s.title as string}</Link></td>
                    <td className="nowrap">{date(s.bid_due as string | null)}</td>
                    <td className="right">{b ? money(b.amount as number) : "—"}</td>
                    <td>{b ? BID_STATUS_LABEL[b.status as string] : s.status === "bidding" ? "Waiting for your price" : "Closed"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <h2>My contracts</h2>
      <section className="card table-wrap">
        {cs.length === 0 ? (
          <p className="muted">No contracts yet.</p>
        ) : (
          <table>
            <thead><tr><th>Job</th><th>Work</th><th className="right">Contract</th><th className="right">Billed</th><th className="right">Paid</th><th className="right">Left</th></tr></thead>
            <tbody>
              {cs.map((c) => {
                const l = ledger([c], inv.filter((i) => i.subcontract_id === c.id));
                return (
                  <tr key={c.id}>
                    <td>{jobName.get(c.project_id)}</td>
                    <td><Link href={`/sub/contracts/${c.id}`}>{c.title}</Link></td>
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
      </section>

      {inv.length > 0 && (
        <>
          <h2>Recent invoices</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Job</th><th>Invoice</th><th className="right">Amount</th><th>Status</th></tr></thead>
              <tbody>
                {inv.slice(0, 10).map((i) => (
                  <tr key={i.id}>
                    <td className="nowrap">{date(i.invoice_date)}</td>
                    <td>{jobName.get(i.project_id)}</td>
                    <td><Link href={`/sub/contracts/${i.subcontract_id}`}>{i.invoice_no ?? "—"}</Link><DocLinks docs={docs.get(i.id)} /></td>
                    <td className="right">{money(i.amount)}</td>
                    <td><span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </>
  );
}
