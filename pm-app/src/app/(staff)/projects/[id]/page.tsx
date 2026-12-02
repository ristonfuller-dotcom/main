import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { CONTRACT_TYPE_LABEL, ESTIMATE_STATUS_LABEL, PROJECT_STATUS_LABEL, date, money, pct } from "@/lib/format";
import type { Client, Estimate, Project } from "@/lib/types";
import { loadBudget } from "@/lib/budget";
import { round2 } from "@/lib/estimate-math";
import { deleteProject, updateProject } from "../actions";
import { createEstimate } from "../../estimates/actions";
import { ProjectFields } from "../ProjectForm";
import { ProjectTabs } from "./ProjectTabs";

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; error?: string; edit?: string }>;
}) {
  const { id } = await params;
  const { saved, error, edit } = await searchParams;
  const supabase = await createClient();

  const { data: project } = await supabase.from("projects").select("*").eq("id", id).maybeSingle();
  if (!project) notFound();
  const p = project as Project;

  const [{ data: client }, { data: clients }, { data: estimates }, budget, { data: draws }] = await Promise.all([
    p.client_id ? supabase.from("clients").select("*").eq("id", p.client_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("clients").select("id, name").order("name"),
    supabase.from("estimates").select("*").eq("project_id", id).order("version", { ascending: false }),
    loadBudget(supabase, id),
    supabase.from("draws").select("status, funded_amount").eq("project_id", id),
  ]);

  const ests = (estimates ?? []) as Estimate[];
  const totals = await Promise.all(
    ests.map(async (e) => {
      const { data } = await supabase.rpc("estimate_totals", { p_estimate_id: e.id });
      const t = Array.isArray(data) ? data[0] : data;
      return [e.id, t as { total: number; cost: number } | null] as const;
    }),
  );
  const totalById = new Map(totals);
  const c = client as Client | null;
  const sf = Number(p.square_feet) || 0;
  const funded = round2((draws ?? []).filter((d) => d.status === "funded").reduce((s, d) => s + Number(d.funded_amount ?? 0), 0));
  const hasBudget = budget.rows.some((r) => r.id);

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Projects</Link> / #{p.number}
      </div>
      <div className="page-head">
        <div>
          <h1>{p.name}</h1>
          <div className="row small muted">
            <span className={`badge ${p.status}`}>{PROJECT_STATUS_LABEL[p.status]}</span>
            <span>{c ? CONTRACT_TYPE_LABEL[p.contract_type] : "In-house job"}</span>
            {p.project_type ? <span>{p.project_type}</span> : null}
            {sf ? <a href="?edit=1#details">{sf.toLocaleString()} sq ft</a> : <a href="?edit=1#details">Add square feet</a>}
            {p.units ? <span>{p.units} units</span> : null}
            {p.address ? <span>{p.address}</span> : null}
          </div>
        </div>
        <form action={createEstimate}>
          <input type="hidden" name="project_id" value={p.id} />
          <button
            className="btn primary"
            disabled={!!p.signed_estimate_id}
            title={p.signed_estimate_id ? "This job has a signed estimate. Changes go through change orders." : undefined}
          >
            New estimate
          </button>
        </form>
      </div>
      <ProjectTabs id={p.id} active="overview" />
      {saved ? <p className="success">Saved.</p> : null}
      {error ? <p className="error">{error}</p> : null}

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
        <div className="stat">
          <div className="label">Client</div>
          <div className="value" style={{ fontSize: "1rem" }}>
            {c ? <Link href={`/clients/${c.id}`}>{c.name}</Link> : "In-house"}
          </div>
        </div>
      </div>

      {!hasBudget ? (
        <p className="notice">
          No budget yet. Build an estimate and approve it ({c ? "the client signs it, or" : ""} use “Approve as budget”
          for in-house jobs), type a budget in on <Link href={`/projects/${p.id}/budget`}>Budget and costs</Link>, or{" "}
          <Link href="/import">import one from Yardi</Link>.
        </p>
      ) : null}

      <section className="card">
        <h2>Estimates</h2>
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
      </section>

      <details className="card" id="details" open={edit === "1"}>
        <summary>Edit project details (name, address, square feet, units)</summary>
        <form action={updateProject} className="stack" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={p.id} />
          <ProjectFields project={p} clients={clients ?? []} />
          <p className="small muted">Sales tax on this job: {pct(p.tax_rate)} of taxable lines.</p>
          <div>
            <button className="btn primary">Save details</button>
          </div>
        </form>
      </details>

      <details className="card">
        <summary>Delete project</summary>
        <form action={deleteProject} className="row" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={p.id} />
          <label className="check">
            <input type="checkbox" name="confirm" /> Delete this project with its estimates, budget, costs and draws
          </label>
          <button className="btn danger" disabled={!!p.signed_estimate_id}>
            Delete
          </button>
          {p.signed_estimate_id ? <span className="small muted">Jobs with a signed estimate can&apos;t be deleted.</span> : null}
        </form>
      </details>
    </>
  );
}
