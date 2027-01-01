import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { SCOPE_BADGE, SCOPE_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { AllTrades } from "@/components/AllTrades";
import { SubInvoiceTable } from "@/components/SubInvoiceTable";
import { docsForInvoices } from "@/lib/files";
import { addPackages, copyPackages, deleteBidDoc, uploadBidDocs } from "../../bid-actions";
import { TRADES } from "@/lib/trades";
import { ProjectTabs } from "../ProjectTabs";
import { loadScopeMap } from "@/lib/scope-map-load";

export const metadata = { title: "Bids" };

type Scope = { id: string; title: string; trade: string | null; status: string; bid_due: string | null; budget_line_id: string | null };

export default async function ScopesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { id } = await params;
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, number, square_feet").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: scopes }, { data: lines }, { data: subs }, { data: contracts }, { data: invoices }, { data: jobDocs }, { data: otherJobs }, { data: planReads }] = await Promise.all([
    supabase.from("scopes").select("id, title, trade, status, bid_due, budget_line_id").eq("project_id", id).order("created_at"),
    supabase.from("budget_lines").select("id, name, category, budgeted_cost").eq("project_id", id).order("sort"),
    supabase.from("subs").select("id, name, trade").order("name"),
    supabase.from("subcontracts").select("*").eq("project_id", id).order("created_at"),
    supabase.from("sub_invoices").select("*").eq("project_id", id).order("invoice_date", { ascending: false }),
    supabase.from("documents").select("id, file_name, size_bytes").eq("project_id", id).eq("doc_kind", "bid_doc").is("scope_id", null).order("created_at"),
    supabase.from("projects").select("id, name").neq("id", id).order("created_at", { ascending: false }),
    supabase.from("plan_reads").select("status").eq("project_id", id).order("created_at", { ascending: false }).limit(1),
  ]);
  const scopeList = (scopes ?? []) as Scope[];
  const scopeIds = scopeList.map((s) => s.id);
  const [{ data: bids }, { data: invites }, { data: withScopes }] = await Promise.all([
    scopeIds.length
      ? supabase.from("sub_bids").select("scope_id, amount, status").in("scope_id", scopeIds)
      : Promise.resolve({ data: [] as { scope_id: string; amount: number; status: string }[] }),
    scopeIds.length
      ? supabase.from("scope_invites").select("scope_id").in("scope_id", scopeIds)
      : Promise.resolve({ data: [] as { scope_id: string }[] }),
    supabase.from("scopes").select("project_id").neq("project_id", id),
  ]);
  const jobsWithPackages = new Set((withScopes ?? []).map((s) => s.project_id as string));
  const copyFrom = (otherJobs ?? []).filter((j) => jobsWithPackages.has(j.id as string));
  const lineName = new Map((lines ?? []).map((l) => [l.id as string, ((l.category as string) || (l.name as string))]));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const docs = await docsForInvoices(supabase, inv.map((i) => i.id));
  const contractTitle = new Map(cs.map((c) => [c.id, c.title]));
  const back = `/projects/${id}/scopes`;
  const planRead = (planReads?.[0]?.status as string | undefined) ?? null;
  const sf = Number(project.square_feet) || 0;
  const perSf = (n: number | null) => (sf && n != null ? `${money(n / sf)}/sf` : "");
  const have = new Set(scopeList.map((s) => (s.trade ?? "").toLowerCase()));
  const drafts = scopeList.filter((s) => s.status === "draft").length;

  const rows = scopeList.map((s) => {
    const b = (bids ?? []).filter((x) => x.scope_id === s.id && x.status !== "withdrawn");
    const low = b.length ? Math.min(...b.map((x) => Number(x.amount))) : null;
    const awarded = cs.find((c) => c.scope_id === s.id);
    const invited = (invites ?? []).filter((i) => i.scope_id === s.id).length;
    const number = awarded ? Number(awarded.amount) : low;
    return { s, b, low, awarded, invited, number };
  });
  const projected = rows.reduce((t, r) => t + (r.number ?? 0), 0);
  const priced = rows.filter((r) => r.number != null).length;
  // Gaps between trades and doubles on the awarded packages: see Who owns it.
  const mapRows = awardedAny(rows) ? (await loadScopeMap(supabase, id)).rows : [];
  const gaps = mapRows.filter((r) => r.state === "gap").length;
  const doubles = mapRows.filter((r) => r.state === "double" || r.state === "extra").length;

  const waiting = drafts > 0;
  const steps: { label: string; done: boolean; body: React.ReactNode }[] = [
    { label: "plans", done: (jobDocs ?? []).length > 0, body: <><a href="#plans">Upload the plans</a> once. They go with every trade.</> },
    { label: "trades", done: scopeList.length > 0, body: <><a href="#add">Pick the trades</a> you need bids for.</> },
    { label: "send", done: scopeList.length > 0 && !waiting, body: waiting ? <><Link href={`${back}/send`}>Check and send {drafts === 1 ? "the 1 trade" : `the ${drafts} trades`} not sent yet</Link>.</> : <>Check each scope and who gets it, then send.</> },
    { label: "award", done: false, body: <>When bids come in, open the trade, compare, and press Award.</> },
  ];
  const nextStep = steps.findIndex((t) => !t.done);
  const addForm = (
      <form action={addPackages} className="card stack" id="add">
        <h2 style={{ margin: 0 }}>Add trades to bid</h2>
        <input type="hidden" name="project_id" value={id} />
        {TRADES.some((t) => !have.has(t.trade.toLowerCase())) && <AllTrades />}
        <div className="trade-grid">
          {TRADES.map((t) => {
            const already = have.has(t.trade.toLowerCase());
            return (
              <label key={t.trade} className="check" title={t.work.join(", ")}>
                <input type="checkbox" name="trades" data-trade value={t.trade} disabled={already} />
                {t.title}{already ? <span className="small muted"> (added)</span> : null}
              </label>
            );
          })}
        </div>
        <label>Other trades, one per line<textarea name="custom" rows={2} placeholder={"Elevator\nGarage doors"} /></label>
        <div className="row">
          <label>Bids due<input name="bid_due" type="date" /></label>
          <label className="check"><input type="checkbox" name="invite_matching" defaultChecked /> Line up my subs in each trade</label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Next you check each trade&apos;s scope and who gets it. A trade you&apos;ve bid before starts from the scope you used last time. Nothing is sent yet.
        </p>
        <div><button className="btn primary">Add these trades</button></div>
      </form>
  );

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>Bids</h1>
          <div className="small muted">Put each trade out to bid, compare prices, award. Awarded bids become the sub&apos;s contract and the job&apos;s budget.</div>
        </div>
        {drafts > 0 && (
          <Link className="btn primary" href={`/projects/${id}/scopes/send`}>Review and send ({drafts} draft{drafts === 1 ? "" : "s"})</Link>
        )}
      </div>
      <ProjectTabs id={id} active="scopes" />
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      {gaps + doubles > 0 && (
        <p className={gaps ? "error" : "notice"}>
          <Link href={`/projects/${id}/scope-map`}>
            Who owns it: {gaps ? `${gaps} item${gaps === 1 ? "" : "s"} no awarded sub carries` : ""}
            {gaps && doubles ? ", " : ""}
            {doubles ? `${doubles} carried twice or only priced extra` : ""}
          </Link>
        </p>
      )}
      <ol className="notice" style={{ margin: "0 0 1rem", paddingLeft: "2rem" }}>
        {steps.map((t, i) => (
          <li key={t.label} className={t.done ? "muted" : ""}>
            {t.done ? "✓ " : ""}{i === nextStep ? <strong>{t.body}</strong> : t.body}
          </li>
        ))}
      </ol>
      {!scopeList.length && addForm}

      {scopeList.length > 0 && (
        <div className="stats" style={{ marginBottom: "1rem" }}>
          <div className="stat"><div className="label">Packages</div><div className="value">{scopeList.length}</div></div>
          <div className="stat"><div className="label">Out for bids</div><div className="value">{scopeList.filter((s) => s.status === "bidding").length}</div></div>
          <div className="stat"><div className="label">Awarded</div><div className="value">{cs.filter((c) => c.scope_id).length}</div></div>
          <div className="stat">
            <div className="label">Cost so far ({priced} of {scopeList.length} priced)</div>
            <div className="value">{money(projected)}</div>
            {sf ? <div className="small muted">{perSf(projected)} on {sf.toLocaleString()} sf</div> : null}
          </div>
        </div>
      )}

      <section className="card stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id="plans" style={{ margin: 0 }}>Plans and specs for the whole job</h2>
          <span className="small muted">Every sub invited to any package on this job sees these.</span>
        </div>
        {(jobDocs ?? []).length ? (
          <ul className="doc-list">
            {(jobDocs ?? []).map((d) => (
              <li key={d.id as string}>
                <a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">📄 {d.file_name as string}</a>
                <span className="small muted"> {(Number(d.size_bytes) / 1024 / 1024).toFixed(1)} MB</span>
                <form action={deleteBidDoc} style={{ display: "inline" }}>
                  <input type="hidden" name="project_id" value={id} /><input type="hidden" name="doc_id" value={d.id as string} />
                  <button className="btn small danger" aria-label="Remove file">×</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small" style={{ margin: 0 }}>No plans uploaded yet.</p>
        )}
        <form action={uploadBidDocs} className="row">
          <input type="hidden" name="project_id" value={id} />
          <input type="file" name="files" multiple accept="application/pdf,image/jpeg,image/png" aria-label="Plan files" />
          <button className="btn">Upload</button>
          <span className="small muted">PDFs or photos, up to 95 MB each. Pick several at once.</span>
        </form>
        {((jobDocs ?? []).length > 0 || planRead) && (
          <div className="row">
            <Link className="btn" href={`${back}/from-plans`}>
              {planRead === "reading" ? "Reading the plans…" : planRead === "ready" ? "Open the drafts from the plans" : "Draft the trades from these plans"}
            </Link>
            <span className="small muted">Claude reads the plans and drafts a scope for each trade, with the sheet each item is on. You check it before anything is made.</span>
          </div>
        )}
      </section>

      <h2>Trades out to bid</h2>
      <section className="card table-wrap">
        {scopeList.length === 0 ? (
          <p className="muted">
            No trades yet. Tick them in &quot;Add trades to bid&quot; below, or copy them from a past job.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Package</th>
                <th>Bids due</th>
                <th className="right">Invited</th>
                <th className="right">Bids in</th>
                <th className="right">Low bid</th>
                <th className="right">Awarded</th>
                {sf ? <th className="right">$/sf</th> : null}
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, b, low, awarded, invited, number }) => (
                <tr key={s.id}>
                  <td><Link href={`${back}/${s.id}`}>{s.title}</Link>{s.trade && s.trade !== s.title ? <div className="small muted">{s.trade}</div> : null}</td>
                  <td className="nowrap">{date(s.bid_due)}</td>
                  <td className="right">{invited || <span className="late">0</span>}</td>
                  <td className="right">{b.length}</td>
                  <td className="right">{low != null ? money(low) : "—"}</td>
                  <td className="right">{awarded ? <>{money(Number(awarded.amount))}<div className="small muted">{subName.get(awarded.sub_id)}</div></> : "—"}</td>
                  {sf ? <td className="right small">{perSf(number)}</td> : null}
                  <td><span className={`badge ${SCOPE_BADGE[s.status]}`}>{SCOPE_STATUS_LABEL[s.status]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {scopeList.length > 0 && addForm}

      {copyFrom.length > 0 && (
        <form action={copyPackages} className="card row">
          <input type="hidden" name="project_id" value={id} />
          <strong>Copy packages from a past job</strong>
          <select name="from_project_id" aria-label="Job to copy from" required defaultValue="">
            <option value="" disabled>Pick a job…</option>
            {copyFrom.map((j) => <option key={j.id as string} value={j.id as string}>{j.name as string}</option>)}
          </select>
          <label className="row" style={{ flexDirection: "row", alignItems: "center" }}>Bids due<input name="bid_due" type="date" /></label>
          <button className="btn">Copy</button>
          <span className="small muted">Copies names, what&apos;s included and who you invited. Not prices.</span>
        </form>
      )}

      <h2>Sub contracts on this job</h2>
      <section className="card table-wrap">
        {cs.length === 0 ? (
          <p className="muted">None yet. Awarding a bid creates one, or write one below.</p>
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
                <th>Contract</th>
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
                    <td>
                      <Link href={`/projects/${id}/contracts/${c.id}`}>
                        {c.signed_at ? "Signed" : !c.sent_at ? "Draft: fill in and send" : c.sign_required === false ? "Open" : "Waiting for signature"}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div style={{ marginTop: "0.75rem" }}>
          <Link className="btn" href={`/projects/${id}/contracts/new`}>Write a subcontract (no bidding)</Link>
        </div>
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

function awardedAny(rows: { awarded: unknown }[]) {
  return rows.some((r) => Boolean(r.awarded));
}
