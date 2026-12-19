import Link from "next/link";
import { requireSub } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { sendInvoice, sendPaperwork, sendWaiver, signWaiver, setMyTodoDone } from "./actions";
import { WaiversNeeded } from "@/components/WaiversNeeded";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { docsForInvoices } from "@/lib/files";
import { DocLinks } from "@/components/DocLinks";
import { PayMethodCard } from "@/components/PayMethodCard";
import { achArrivesBy, type SubPaySetup } from "@/lib/ach";
import { BID_STATUS_LABEL, INVOICE_BADGE, INVOICE_STATUS_LABEL, ledger, needsSignature, type SubInvoice, type Subcontract } from "@/lib/subs";

export const metadata = { title: "My work" };

export default async function SubHome({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string; paperwork?: string; waiver?: string; pay?: string }> }) {
  const { error, sent, paperwork, waiver, pay } = await searchParams;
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
  const today = todayLocal();
  const [{ data: taskRows }, { data: todoRows }] = await Promise.all([
    supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, status").neq("status", "done").order("start_date"),
    supabase.from("todos").select("id, project_id, kind, title, location, due_date, done_at").order("created_at"),
  ]);
  const [{ data: myDocs }, { data: mine }, { data: missingRows }, { data: rule }] = await Promise.all([
    supabase.from("documents").select("id, file_name, doc_kind").eq("sub_id", me.sub_id).order("created_at", { ascending: false }),
    supabase.from("subs").select("insurance_expires, workers_comp_expires, workers_comp_exempt, w9_received, email, pay_method, pay_email, ach_status").eq("id", me.sub_id).maybeSingle(),
    supabase.rpc("sub_paperwork_missing", { p_sub_id: me.sub_id }),
    supabase.from("company_settings").select("require_paperwork").maybeSingle(),
  ]);
  const missing = ((missingRows as string[] | null) ?? []).filter(Boolean);
  const blocked = missing.length > 0 && rule?.require_paperwork !== false;
  const in30 = todayLocal(30);
  const expiringSoon = [mine?.insurance_expires, mine?.workers_comp_exempt ? null : mine?.workers_comp_expires].some((d) => d && (d as string) <= in30);
  const myTasks = (taskRows ?? []) as { id: string; project_id: string; name: string; start_date: string | null; end_date: string | null; status: string }[];
  const myTodos = ((todoRows ?? []) as { id: string; project_id: string; kind: string; title: string; location: string | null; due_date: string | null; done_at: string | null }[])
    .filter((t) => !t.done_at);
  const jobName = new Map(((jobs as { id: string; name: string }[] | null) ?? []).map((j) => [j.id, j.name]));
  const myBid = new Map((bids ?? []).map((b) => [b.scope_id as string, b]));
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const total = ledger(cs, inv);
  const docs = await docsForInvoices(supabase, inv.slice(0, 10).map((i) => i.id));
  const toSign = cs.filter(needsSignature);
  const open = cs.filter((c) => !needsSignature(c) && ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining > 0);
  const openScopes = (scopes ?? []).filter((s) => s.status === "bidding" || myBid.has(s.id as string));

  const payMe = {
    pay_method: (mine?.pay_method as SubPaySetup["pay_method"]) ?? null,
    ach_status: ((mine?.ach_status as SubPaySetup["ach_status"]) ?? "none"),
    pay_email: (mine?.pay_email as string | null) ?? null,
    email: (mine?.email as string | null) ?? null,
  };
  // Ask up front until they pick, while the bank form is out, or right after a change.
  const payUpFront = !!pay || (cs.length > 0 && !payMe.pay_method) || (payMe.pay_method === "ach" && payMe.ach_status !== "ready");
  const paidText = (i: SubInvoice) =>
    i.status !== "paid" || !i.paid_date
      ? null
      : i.paid_method === "ach"
        ? `Direct deposit ${date(i.paid_date)} · in your bank by ${date(achArrivesBy(i.paid_date))}`
        : `Paid ${date(i.paid_date)}${i.paid_ref ? ` · ${i.paid_ref}` : ""}`;
  const docsOf = (k: string) => ((myDocs ?? []) as { id: string; file_name: string; doc_kind: string }[]).filter((d) => d.doc_kind === k);
  const paperworkCard = (
    <form action={sendPaperwork} className="card stack" id="paperwork">
      <h2 style={{ margin: 0 }}>My paperwork</h2>
      {missing.length > 0 ? (
        <div className="notice small">
          <strong>Still needed:</strong> {missing.join("; ")}.
        </div>
      ) : (
        <p className="success small" style={{ margin: 0 }}>All set. Update it here whenever your insurance renews.</p>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        Your insurance agent can send you a certificate of insurance (COI). One certificate usually shows both your liability
        insurance and your workers comp, with their end dates.
      </p>
      <div className="form-grid">
        <label>Liability insurance good until<input type="date" name="insurance_expires" defaultValue={(mine?.insurance_expires as string) ?? ""} /></label>
        <label>Workers comp good until<input type="date" name="workers_comp_expires" defaultValue={(mine?.workers_comp_expires as string) ?? ""} /></label>
        <label>Certificate of insurance (PDF or photo)<input type="file" name="insurance_file" accept="application/pdf,image/jpeg,image/png" /></label>
        <label className="check"><input type="checkbox" name="workers_comp_exempt" defaultChecked={!!mine?.workers_comp_exempt} /> I have no employees, so I don&apos;t carry workers comp</label>
        <label>W-9 (PDF or photo){mine?.w9_received ? <span className="small" style={{ fontWeight: 400 }}>We have yours. Send a new one only if it changed.</span> : null}<input type="file" name="w9_file" accept="application/pdf,image/jpeg,image/png" /></label>
      </div>
      {(docsOf("insurance").length > 0 || docsOf("w9").length > 0) && (
        <div className="small">
          {[...docsOf("insurance"), ...docsOf("w9")].map((d) => <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 {d.file_name}</a>)}
        </div>
      )}
      <div><button className="btn primary">Save paperwork</button></div>
    </form>
  );

  return (
    <>
      <h1>My work</h1>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Invoice sent. Sign the lien waiver we filled in from it (below) so it can be paid. You&apos;ll see it change to Approved, then Paid.</p>}
      {paperwork && <p className="success">Thanks, your paperwork is saved.</p>}
      {waiver && <p className="success">Thanks, your lien waiver is in.</p>}
      {pay === "ach" && <p className="success">Got it: direct deposit. Watch your email for a secure form from QuickBooks (Intuit) to add your bank.</p>}
      {pay === "check" && <p className="success">Got it: you&apos;ll be paid by check.</p>}
      {pay === "ready" && <p className="success">Thanks. Your next payment goes straight to your bank.</p>}
      {toSign.length > 0 && (
        <section className="banner-bad">
          <div className="banner-title">Contract{toSign.length === 1 ? "" : "s"} to sign ({toSign.length})</div>
          <div>You got the work. Read and sign before you send invoices.</div>
          <div className="row" style={{ marginTop: 6 }}>
            {toSign.map((c) => (
              <Link key={c.id} className="btn primary" href={`/sub/contracts/${c.id}#sign`}>
                {jobName.get(c.project_id)}: {c.title} ({money(c.amount)})
              </Link>
            ))}
          </div>
        </section>
      )}
      <WaiversNeeded invoices={inv} back="/sub" action={sendWaiver} signAction={signWaiver} titles={new Map(cs.map((c) => [c.id, `${jobName.get(c.project_id) ?? ""}: ${c.title}`]))} />
      {(missing.length > 0 || paperwork || expiringSoon) && paperworkCard}
      {payUpFront && <PayMethodCard me={payMe} />}
      {open.length > 0 && blocked && (
        <div className="banner-bad">
          <div className="banner-title">Send an invoice: locked</div>
          <div>Your paperwork above isn&apos;t complete yet. Fill it in and save, and this form opens right away.</div>
        </div>
      )}
      {open.length > 0 && !blocked && (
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
            <label>Invoice #<input name="invoice_no" required /></label>
            <label>Invoice date<input name="invoice_date" type="date" /></label>
            <label>Due date<input name="due_date" type="date" /></label>
            <label>Work from<input name="period_from" type="date" /></label>
            <label>Work to<input name="period_to" type="date" /></label>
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

      {(myTasks.length > 0 || cs.length > 0) && (
        <>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <h2>My schedule</h2>
            <Link className="btn small" href="/sub/schedule">See the whole job schedule</Link>
          </div>
          {myTasks.length === 0 ? (
            <section className="card"><p className="muted" style={{ margin: 0 }}>No dates set for you yet. Check the whole job schedule to see where things stand.</p></section>
          ) : (
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Job</th><th>Work</th><th>Start</th><th>End</th></tr></thead>
              <tbody>
                {myTasks.map((t) => (
                  <tr key={t.id}>
                    <td>{jobName.get(t.project_id)}</td>
                    <td>{t.name}{t.start_date && t.end_date && t.start_date <= today && t.end_date >= today ? <span className="badge active" style={{ marginLeft: 6 }}>Now</span> : null}</td>
                    <td className="nowrap">{t.start_date ? date(t.start_date) : <span className="muted">Dates to be set</span>}</td>
                    <td className="nowrap">{t.end_date ? date(t.end_date) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          )}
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

      {missing.length === 0 && !paperwork && !expiringSoon && (
        <details className="card">
          <summary>My paperwork (all set{mine?.insurance_expires ? `, insurance good until ${date(mine.insurance_expires as string)}` : ""})</summary>
          {paperworkCard}
        </details>
      )}

      {!payUpFront && (
        <details className="card">
          <summary>How I get paid ({payMe.pay_method === "ach" ? "direct deposit" : "check"})</summary>
          <PayMethodCard me={payMe} />
        </details>
      )}

      <h2>Asked to bid</h2>
      <p className="small muted" style={{ marginTop: 0 }}>Open a package to see the plans and send your price.</p>
      <PaperworkRule />
      <section className="card table-wrap">
        {openScopes.length === 0 ? (
          <p className="muted">Nothing to bid on right now.</p>
        ) : (
          <table>
            <thead><tr><th>Job</th><th>Package</th><th>Bids due</th><th className="right">Your price</th><th>Status</th><th></th></tr></thead>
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
                    <td><Link className="btn small" href={`/sub/scopes/${s.id}`}>{s.status === "bidding" ? (b ? "View plans or change bid" : "View plans and bid") : "View"}</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <h2>My contracts</h2>
      {!blocked && <PaperworkRule />}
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
                    <td>
                      <span className={`badge ${INVOICE_BADGE[i.status]}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                      {paidText(i) ? <div className="small muted">{paidText(i)}</div> : null}
                    </td>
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
