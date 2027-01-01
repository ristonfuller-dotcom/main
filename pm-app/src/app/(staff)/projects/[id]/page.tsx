import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { CONTRACT_TYPE_LABEL, ESTIMATE_STATUS_LABEL, PROJECT_STATUS_LABEL, date, money, pct } from "@/lib/format";
import type { Client, Estimate, Project } from "@/lib/types";
import { loadBudget } from "@/lib/budget";
import { ProjectedFinal } from "@/components/ProjectedFinal";
import { round2 } from "@/lib/estimate-math";
import { deleteProject, updateProject } from "../actions";
import { createEstimate } from "../../estimates/actions";
import { moveEquipment } from "../../equipment/actions";
import { EQUIPMENT_COLUMNS, type Equipment } from "@/lib/equipment";
import { ProjectFields } from "../ProjectForm";
import { ProjectTabs } from "./ProjectTabs";
import { clientFeaturesOn } from "@/lib/settings";
import { ExpandRow } from "@/components/ExpandRow";
import { WaitingCard } from "@/components/WaitingCard";
import { payBlockers } from "@/lib/pay-check";
import { jobPipeline, pipelineTotals, type PipeBid, type PipeContract, type PipeInvoice, type PipeScope } from "@/lib/pipeline";

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; error?: string; edit?: string; ok?: string }>;
}) {
  const { id } = await params;
  const { saved, error, edit, ok } = await searchParams;
  const supabase = await createClient();
  const me = await getProfile();
  const isOwner = me?.role === "owner";

  const { data: project } = await supabase.from("projects").select("*").eq("id", id).maybeSingle();
  if (!project) notFound();
  const p = project as Project;

  const [{ data: client }, { data: clients }, { data: estimates }, budget, { data: draws }, { data: scopes }, { data: gear }, showClient, { data: contracts }, { data: subInv }, { data: subs }] = await Promise.all([
    p.client_id ? supabase.from("clients").select("*").eq("id", p.client_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("clients").select("id, name").order("name"),
    supabase.from("estimates").select("*").eq("project_id", id).order("version", { ascending: false }),
    loadBudget(supabase, id),
    supabase.from("draws").select("status, funded_amount").eq("project_id", id),
    supabase.from("scopes").select("id, title, trade, status").eq("project_id", id).order("created_at"),
    supabase.from("equipment").select(EQUIPMENT_COLUMNS).eq("project_id", id).order("name"),
    clientFeaturesOn(),
    supabase.from("subcontracts").select("id, scope_id, sub_id, title, amount, sent_at, signed_at, sign_required").eq("project_id", id).order("created_at"),
    supabase.from("sub_invoices").select("id, subcontract_id, invoice_no, invoice_date, due_date, period_from, period_to, notes, description, paid_date, paid_ref, amount, status, retainage_held, is_retainage_release, extra_amount").eq("project_id", id).order("invoice_date"),
    supabase.from("subs").select("id, name"),
  ]);
  const scopeRows = (scopes ?? []) as PipeScope[];
  const scopeIds = scopeRows.map((x) => x.id);
  const [{ data: invites }, { data: bids }] = scopeIds.length
    ? await Promise.all([
        supabase.from("scope_invites").select("scope_id").in("scope_id", scopeIds),
        supabase.from("sub_bids").select("scope_id, sub_id, amount, status").in("scope_id", scopeIds),
      ])
    : [{ data: [] }, { data: [] }];
  const invitedCount = new Map<string, number>();
  for (const i of invites ?? []) invitedCount.set(i.scope_id as string, (invitedCount.get(i.scope_id as string) ?? 0) + 1);
  const approvedIds = ((subInv ?? []) as { id: string; status: string }[]).filter((i) => i.status === "approved").map((i) => i.id);
  const held = approvedIds.length ? await payBlockers(supabase, approvedIds) : new Map<string, string[]>();
  const pipe = jobPipeline(
    id,
    scopeRows,
    (bids ?? []) as PipeBid[],
    invitedCount,
    (contracts ?? []) as PipeContract[],
    ((subInv ?? []) as PipeInvoice[]).map((i) => ({ ...i, held: (held.get((i as unknown as { id: string }).id)?.length ?? 0) > 0 })),
    new Map((subs ?? []).map((x) => [x.id as string, x.name as string])),
  );
  const pt = pipelineTotals(pipe);
  const subNames = new Map((subs ?? []).map((x) => [x.id as string, x.name as string]));
  type InvRow = { id: string; subcontract_id: string; invoice_no: string | null; invoice_date: string; due_date: string | null; period_from: string | null; period_to: string | null; notes: string | null; description: string | null; paid_date: string | null; paid_ref: string | null; amount: number; status: string };
  const invRows = (subInv ?? []) as InvRow[];
  const bidRows = (bids ?? []) as { scope_id: string; sub_id: string; amount: number; status: string }[];
  const { data: invDocs } = invRows.length
    ? await supabase.from("documents").select("id, sub_invoice_id").in("sub_invoice_id", invRows.map((i) => i.id))
    : { data: [] as { id: string; sub_invoice_id: string }[] };
  const pdfOf = new Map((invDocs ?? []).map((d) => [d.sub_invoice_id as string, d.id as string]));
  // What each trade row is made of: invoices for an awarded trade, bids for one still out.
  const pipeDetail = (key: string) => {
    const inv = invRows.filter((i) => i.subcontract_id === key);
    if (inv.length)
      return (
        <table>
          <thead><tr><th>Date</th><th>Invoice #</th><th>What for</th><th>Work period</th><th>Status</th><th className="num">Amount</th><th /></tr></thead>
          <tbody>
            {inv.map((i) => (
              <tr key={i.id}>
                <td className="nowrap">{date(i.invoice_date)}{i.due_date ? <div className="small muted">Due {date(i.due_date)}</div> : null}</td>
                <td className="small">{i.invoice_no}</td>
                <td className="small">{i.description}{i.notes ? <div>📝 {i.notes}</div> : null}</td>
                <td className="small nowrap">{i.period_from || i.period_to ? `${i.period_from ? date(i.period_from) : "…"} to ${i.period_to ? date(i.period_to) : "…"}` : ""}</td>
                <td className="small">{i.status === "paid" ? `Paid ${date(i.paid_date)}${i.paid_ref ? ` · ${i.paid_ref}` : ""}` : i.status === "submitted" ? "To approve" : i.status === "approved" ? "To pay" : "Rejected"}</td>
                <td className="num">{money(i.amount)}</td>
                <td className="small">{pdfOf.get(i.id) ? <a href={`/files/${pdfOf.get(i.id)}`} target="_blank" rel="noopener noreferrer">📄 PDF</a> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    const b = bidRows.filter((x) => x.scope_id === key && x.status !== "withdrawn").sort((x, y) => Number(x.amount) - Number(y.amount));
    if (b.length)
      return (
        <table>
          <thead><tr><th>Sub</th><th>Status</th><th className="num">Bid</th></tr></thead>
          <tbody>
            {b.map((x) => (
              <tr key={x.sub_id}>
                <td>{subNames.get(x.sub_id) ?? "Sub"}</td>
                <td className="small">{x.status}</td>
                <td className="num">{money(x.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    return null;
  };
  const { data: papers } = isOwner ? await supabase.rpc("job_signed_papers", { p_project: p.id }) : { data: null };
  const signedPapers = papers as string | null;
  const onSite = (gear ?? []) as Equipment[];

  const ests = (estimates ?? []) as Estimate[];
  const totals = await Promise.all(
    ests.map(async (e) => {
      const { data } = await supabase.rpc("estimate_totals", { p_estimate_id: e.id });
      const t = Array.isArray(data) ? data[0] : data;
      return [e.id, t as { total: number; cost: number } | null] as const;
    }),
  );
  const totalById = new Map(totals);
  const c = showClient ? (client as Client | null) : null;
  const sf = Number(p.square_feet) || 0;
  const funded = round2((draws ?? []).filter((d) => d.status === "funded").reduce((s, d) => s + Number(d.funded_amount ?? 0), 0));
  const hasBudget = budget.rows.some((r) => r.id);

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / #{p.number}
      </div>
      <div className="page-head">
        <div>
          <h1>{p.name}</h1>
          <div className="row small muted">
            <span className={`badge ${p.status}`}>{PROJECT_STATUS_LABEL[p.status]}</span>
            {c ? <span>{CONTRACT_TYPE_LABEL[p.contract_type]}</span> : null}
            {p.project_type ? <span>{p.project_type}</span> : null}
            {sf ? <a href="?edit=1#details">{sf.toLocaleString()} sq ft</a> : <a href="?edit=1#details">Add square feet</a>}
            {p.units ? <span>{p.units} units</span> : null}
            {p.address ? <span>{p.address}</span> : null}
          </div>
        </div>
        <div className="row">
          <Link className="btn" href={`/projects/new/like?from=${p.id}`} title="New job with this job's bid packages, schedule and a starting budget">
            Start a job like this
          </Link>
          {c ? (
            <form action={createEstimate}>
              <input type="hidden" name="project_id" value={p.id} />
              <button
                className="btn"
                disabled={!!p.signed_estimate_id}
                title={p.signed_estimate_id ? "This job has a signed estimate. Changes go through change orders." : "Optional: a priced estimate for the client to sign"}
              >
                New client estimate
              </button>
            </form>
          ) : null}
        </div>
      </div>
      <ProjectTabs id={p.id} active="overview" />
      {saved ? <p className="success">Saved.</p> : null}
      {ok ? <p className="success">{ok}</p> : null}
      {error ? <p className="error">{error}</p> : null}

      <WaitingCard projectId={p.id} meId={me?.id ?? ""} />

      <section className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2 style={{ margin: 0 }}>Trades: bid to paid</h2>
            <div className="small muted">
              {pipe.length === 0
                ? "Every trade on this job, from bids to paid, shows here."
                : pt.todo
                  ? pt.todo === 1 ? "1 thing needs you. Press the button on that row." : `${pt.todo} things need you. Press the button on each row.`
                  : "Nothing needs you right now."}
            </div>
          </div>
          <Link className={`btn small${pipe.length ? "" : " primary"}`} href={`/projects/${p.id}/scopes#add`}>Add trades to bid</Link>
        </div>
        {pipe.length === 0 ? (
          <div className="notice" style={{ marginBottom: 0, marginTop: "0.75rem" }}>
            <strong>Start here:</strong> press <Link href={`/projects/${p.id}/scopes#add`}>Add trades to bid</Link>, tick the trades (drywall,
            plumbing…), upload the plans, and send them to your subs. Their bids come back here.
          </div>
        ) : (
          <div className="table-wrap" style={{ marginTop: "0.75rem" }}>
            <table className="pipeline">
              <thead>
                <tr>
                  <th>Trade</th>
                  <th>Where it&apos;s at</th>
                  <th>Sub</th>
                  <th className="right">Price</th>
                  <th className="right">Billed</th>
                  <th className="right">Paid</th>
                  <th className="right">Left to bill</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {pipe.map((r) => {
                  const detail = pipeDetail(r.key);
                  return (
                  <ExpandRow key={r.key} colSpan={8} disabled={!detail} detail={detail} label={<Link href={r.href}>{r.trade}</Link>} cells={<>
                    <td><span className={`stage ${r.tone}`}>{r.stage}</span></td>
                    <td className="small">{r.who ?? <span className="muted">—</span>}</td>
                    <td className="right nowrap">
                      {r.price !== null ? money(r.price) : <span className="muted">—</span>}
                      {r.priceNote && r.priceNote !== "contract" ? <div className="small muted">{r.priceNote}</div> : null}
                    </td>
                    <td className="right">{r.billed ? money(r.billed) : <span className="muted">—</span>}</td>
                    <td className="right">{r.paid ? money(r.paid) : <span className="muted">—</span>}</td>
                    <td className="right">{r.left !== null ? money(r.left) : <span className="muted">—</span>}</td>
                    <td className="right">{r.next ? <Link className="btn small primary" href={r.next.href}>{r.next.label}</Link> : null}</td>
                  </>} />
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={3}>Total</th>
                  <th className="right">{money(pt.price)}</th>
                  <th className="right">{money(pt.billed)}</th>
                  <th className="right">{money(pt.paid)}</th>
                  <th className="right">{money(pt.left)}</th>
                  <th></th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <ProjectedFinal f={budget.forecast} jobDone={budget.jobDone} budgetHref={`/projects/${p.id}/budget`} sf={sf} />

      <div className="stats" style={{ marginBottom: "1rem" }}>
        {c ? (
          <div className="stat">
            <div className="label">Contract price</div>
            <div className="value">{money(p.contract_price)}</div>
          </div>
        ) : null}
        <div className="stat">
          <div className="label">Budget</div>
          <div className="value">{hasBudget ? money(budget.totals.budget) : "—"}</div>
        </div>
        <div className="stat">
          <div className="label">Spent</div>
          <div className="value">{money(budget.totals.actual)}</div>
        </div>
        <div className="stat">
          <div className="label">Left in budget</div>
          <div className="value">{hasBudget ? money(budget.totals.remaining) : "—"}</div>
        </div>
        <div className="stat">
          <div className="label">Cost per sq ft</div>
          <div className="value">{sf ? money(round2(budget.totals.actual / sf)) : "—"}</div>
        </div>
        <div className="stat">
          <div className="label">Draws funded</div>
          <div className="value">{money(funded)}</div>
        </div>
        {c ? (
          <div className="stat">
            <div className="label">Client</div>
            <div className="value" style={{ fontSize: "1rem" }}>
              <Link href={`/clients/${c.id}`}>{c.name}</Link>
            </div>
          </div>
        ) : null}
      </div>


      <section className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>Equipment on this job</h2>
          <Link className="btn small" href={`/equipment?to=${p.id}`}>Send equipment here</Link>
        </div>
        {onSite.length === 0 ? (
          <p className="muted small" style={{ marginBottom: 0 }}>None of our equipment is here.</p>
        ) : (
          <form action={moveEquipment}>
            <input type="hidden" name="to" value="yard" />
            <input type="hidden" name="back" value={`/projects/${p.id}`} />
            <ul className="doc-list">
              {onSite.map((e) => (
                <li key={e.id}>
                  <label className="check" style={{ display: "inline-flex" }}>
                    <input type="checkbox" name="ids" value={e.id} aria-label={`Back to yard: ${e.name}`} />
                    <span>
                      <Link href={`/equipment/${e.id}`}>{e.name}</Link>
                      {e.quantity > 1 ? ` × ${e.quantity}` : ""}
                      {e.tag ? <span className="muted small"> · {e.tag}</span> : null}
                      <span className="muted small"> · since {date(e.since)}</span>
                      {e.status === "repair" ? <span className="late small"> · needs repair</span> : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <button className="btn small">Send checked back to the yard</button>
          </form>
        )}
      </section>

      {!hasBudget ? (
        <p className="notice">
          No budget yet. It fills in as you award sub bids on the <Link href={`/projects/${p.id}/scopes`}>Bids</Link> tab. You can also type
          one in on <Link href={`/projects/${p.id}/budget`}>Budget and costs</Link> or <Link href="/import">import one from Yardi</Link>.
        </p>
      ) : null}

      {showClient && (c || ests.length) ? (
      <details className="card" open={!!c && ests.length > 0}>
        <summary>{c ? "Client estimates (optional, for jobs you price to a client)" : "Old estimates"}</summary>
        {ests.length === 0 ? (
          <p className="muted">No estimates yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Title</th>
                  <th>Status</th>
                  <th className="num">Cost</th>
                  <th className="num">Price</th>
                  <th className="hide-sm">Updated</th>
                </tr>
              </thead>
              <tbody>
                {ests.map((e) => (
                  <tr key={e.id}>
                    <td>v{e.version}</td>
                    <td>
                      <Link href={`/estimates/${e.id}`}>{e.title}</Link>
                    </td>
                    <td>
                      <span className={`badge ${e.status}`}>{e.status === "signed" && !c ? "Approved" : ESTIMATE_STATUS_LABEL[e.status]}</span>
                    </td>
                    <td className="num">{money(totalById.get(e.id)?.cost)}</td>
                    <td className="num">{money(totalById.get(e.id)?.total)}</td>
                    <td className="hide-sm">{date(e.signed_at ?? e.sent_at ?? e.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
      ) : null}

      <details className="card" id="details" open={edit === "1"}>
        <summary>Edit job details (name, address, square feet, units, lender)</summary>
        <form action={updateProject} className="stack" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={p.id} />
          <ProjectFields project={p} clients={clients ?? []} showClient={showClient} />
          {showClient ? <p className="small muted">Sales tax on this job: {pct(p.tax_rate)} of taxable lines.</p> : null}
          <div>
            <button className="btn primary">Save details</button>
          </div>
        </form>
      </details>

      {isOwner ? (
      <details className="card">
        <summary>Delete job</summary>
        {signedPapers ? (
          <p style={{ marginBottom: 0 }}>
            This job has signed papers ({signedPapers}), so it can&apos;t be deleted. To take it off your list, set its status to Done or Dropped.
          </p>
        ) : (
        <form action={deleteProject} className="row" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={p.id} />
          <label className="check">
            <input type="checkbox" name="confirm" /> Delete this job with its bids, budget, costs and draws
          </label>
          {p.signed_estimate_id ? (
            <label className="check">
              <input type="checkbox" name="confirm_signed" /> This job has a signed estimate. Delete it and the estimate anyway
            </label>
          ) : null}
          <button className="btn danger">Delete</button>
        </form>
        )}
      </details>
      ) : null}
    </>
  );
}
