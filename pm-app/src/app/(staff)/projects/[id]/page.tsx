import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  CONTRACT_TYPE_LABEL,
  ESTIMATE_STATUS_LABEL,
  PROJECT_STATUS_LABEL,
  date,
  money,
  pct,
} from "@/lib/format";
import type { BudgetLine, Client, CostCode, CostType, Estimate, Project } from "@/lib/types";
import { round2 } from "@/lib/estimate-math";
import { deleteProject, updateProject } from "../actions";
import { createEstimate } from "../../estimates/actions";
import { ProjectFields } from "../ProjectForm";

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { id } = await params;
  const { saved, error } = await searchParams;
  const supabase = await createClient();

  const { data: project } = await supabase.from("projects").select("*").eq("id", id).maybeSingle();
  if (!project) notFound();
  const p = project as Project;

  const [{ data: client }, { data: clients }, { data: estimates }, { data: budget }, { data: codes }, { data: types }] =
    await Promise.all([
      p.client_id
        ? supabase.from("clients").select("*").eq("id", p.client_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from("clients").select("id, name").order("name"),
      supabase.from("estimates").select("*").eq("project_id", id).order("version", { ascending: false }),
      supabase.from("budget_lines").select("*").eq("project_id", id).order("created_at"),
      supabase.from("cost_codes").select("*"),
      supabase.from("cost_types").select("*"),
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

  const budgetLines = (budget ?? []) as BudgetLine[];
  const codeById = new Map(((codes ?? []) as CostCode[]).map((c) => [c.id, c]));
  const typeById = new Map(((types ?? []) as CostType[]).map((t) => [t.id, t]));
  const budgetCost = round2(budgetLines.reduce((s, b) => s + Number(b.budgeted_cost), 0));
  const budgetPrice = round2(budgetLines.reduce((s, b) => s + Number(b.price), 0));
  const c = client as Client | null;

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
            <span>{CONTRACT_TYPE_LABEL[p.contract_type]}</span>
            {p.address ? <span>{p.address}</span> : null}
          </div>
        </div>
        <form action={createEstimate}>
          <input type="hidden" name="project_id" value={p.id} />
          <button className="btn primary" disabled={!!p.signed_estimate_id} title={p.signed_estimate_id ? "This job has a signed estimate. Changes go through change orders." : undefined}>
            New estimate
          </button>
        </form>
      </div>
      {saved ? <p className="success">Saved.</p> : null}
      {error ? <p className="error">{error}</p> : null}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat">
          <div className="label">Contract price</div>
          <div className="value">{money(p.contract_price)}</div>
        </div>
        <div className="stat">
          <div className="label">Budgeted cost</div>
          <div className="value">{budgetLines.length ? money(budgetCost) : "—"}</div>
        </div>
        <div className="stat">
          <div className="label">Budgeted profit</div>
          <div className="value">{budgetLines.length ? money(round2(budgetPrice - budgetCost)) : "—"}</div>
        </div>
        <div className="stat">
          <div className="label">Client</div>
          <div className="value" style={{ fontSize: "1rem" }}>
            {c ? <Link href={`/clients/${c.id}`}>{c.name}</Link> : "None yet"}
          </div>
        </div>
      </div>

      <section className="card">
        <h2>Estimates</h2>
        {ests.length === 0 ? (
          <p className="muted">No estimates yet. Start one with New estimate.</p>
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
                      <span className={`badge ${e.status}`}>{ESTIMATE_STATUS_LABEL[e.status]}</span>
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

      <section className="card">
        <h2>Budget</h2>
        {budgetLines.length === 0 ? (
          <p className="muted">The budget fills in when the client signs an estimate.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Cost code</th>
                  <th>Type</th>
                  <th>Item</th>
                  <th className="num">Budgeted cost</th>
                  <th className="num">Price</th>
                  <th className="num hide-sm">Actual cost</th>
                </tr>
              </thead>
              <tbody>
                {budgetLines.map((b) => {
                  const code = b.cost_code_id ? codeById.get(b.cost_code_id) : null;
                  return (
                    <tr key={b.id}>
                      <td>{code ? `${code.code} ${code.name}` : <span className="muted">—</span>}</td>
                      <td>{b.cost_type_id ? typeById.get(b.cost_type_id)?.name : "—"}</td>
                      <td>
                        {b.name}
                        {b.is_allowance ? <span className="badge" style={{ marginLeft: 6 }}>Allowance</span> : null}
                      </td>
                      <td className="num">{money(b.budgeted_cost)}</td>
                      <td className="num">{money(b.price)}</td>
                      <td className="num muted hide-sm">Coming with job costing</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>Total (before tax)</td>
                  <td className="num">{money(budgetCost)}</td>
                  <td className="num">{money(budgetPrice)}</td>
                  <td className="hide-sm" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <details className="card">
        <summary>Project details</summary>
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
            <input type="checkbox" name="confirm" /> Delete this project with its estimates and budget
          </label>
          <button className="btn danger" disabled={!!p.signed_estimate_id}>
            Delete
          </button>
          {p.signed_estimate_id ? <span className="small muted">Signed jobs can&apos;t be deleted.</span> : null}
        </form>
      </details>
    </>
  );
}
