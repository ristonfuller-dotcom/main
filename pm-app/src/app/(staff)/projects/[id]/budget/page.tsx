import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadBudget } from "@/lib/budget";
import { date, money } from "@/lib/format";
import { round2 } from "@/lib/estimate-math";
import { addCost, deleteBudgetLine, deleteCost, saveBudgetLine, setVendorCategory } from "../../budget-actions";
import { ProjectTabs } from "../ProjectTabs";

export const metadata = { title: "Budget and costs" };

type Cost = {
  id: string;
  entry_date: string | null;
  vendor: string | null;
  invoice_no: string | null;
  description: string | null;
  category: string | null;
  amount: number;
  source: string;
};

const pctOf = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");

export default async function BudgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string; imported?: string; all?: string; total?: string; left_out?: string; dups?: string }>;
}) {
  const { id } = await params;
  const { error, imported, all, total, left_out, dups, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, number, square_feet").eq("id", id).maybeSingle();
  if (!project) notFound();

  const [budget, { data: costRows }] = await Promise.all([
    loadBudget(supabase, id),
    supabase.from("cost_entries").select("*").eq("project_id", id).order("entry_date", { ascending: false }),
  ]);
  const costs = (costRows ?? []) as Cost[];
  const lines = budget.rows.filter((r) => r.id);
  const categories = [...new Set([...budget.rows.map((r) => r.label), ...costs.map((c) => c.category ?? "")])]
    .filter((c) => c && c !== "Uncategorized")
    .sort();

  const unsorted = new Map<string, { total: number; count: number; sample: string }>();
  for (const c of costs) {
    if (c.category !== "Uncategorized" || !c.vendor) continue;
    const v = unsorted.get(c.vendor) ?? { total: 0, count: 0, sample: c.description ?? "" };
    v.total += Number(c.amount);
    v.count += 1;
    unsorted.set(c.vendor, v);
  }
  const sf = Number(project.square_feet) || 0;
  const shownCosts = all ? costs : costs.slice(0, 100);

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name}</Link>
      </div>
      <h1>Budget and costs</h1>
      <ProjectTabs id={id} active="budget" />
      {error ? <p className="error">{error}</p> : null}
      {ok ? <p className="success">{ok}</p> : null}
      {imported ? (
        <p className="success">
          Imported {imported} costs from the ledger{total ? `, totaling ${total}` : ""}.
          {left_out && left_out !== "0" ? ` Left out ${left_out} rows that are not job cost.` : ""}
        </p>
      ) : null}
      {dups ? (
        <div className="notice">
          <strong>Skipped these bills because they were entered twice in Yardi.</strong> Fix them in Yardi so the books
          match:
          <ul>
            {dups.split("|").map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Budget</div><div className="value">{money(budget.totals.budget)}</div></div>
        <div className="stat"><div className="label">Committed</div><div className="value">{money(budget.totals.committed)}</div></div>
        <div className="stat"><div className="label">Spent</div><div className="value">{money(budget.totals.actual)}</div></div>
        <div className="stat"><div className="label">Drawn</div><div className="value">{money(budget.totals.drawn)}</div></div>
        <div className="stat">
          <div className="label">Spent per sq ft</div>
          <div className="value">{sf ? money(round2(budget.totals.actual / sf)) : "—"}</div>
        </div>
      </div>

      {unsorted.size ? (
        <section className="card">
          <h2>Sort these vendors</h2>
          <p className="small muted">
            These costs couldn&apos;t be placed in a category. Pick one for each vendor. It&apos;s remembered for future imports.
          </p>
          <datalist id="cats">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <div className="table-wrap">
            <table>
              <tbody>
                {[...unsorted.entries()]
                  .sort((a, b) => b[1].total - a[1].total)
                  .map(([vendor, v]) => (
                    <tr key={vendor}>
                      <td>
                        <strong>{vendor}</strong>
                        <div className="small muted">
                          {v.count} bill{v.count > 1 ? "s" : ""}
                          {v.sample ? ` · e.g. “${v.sample.slice(0, 70)}”` : ""}
                        </div>
                      </td>
                      <td className="num">{money(round2(v.total))}</td>
                      <td>
                        <form action={setVendorCategory} className="row">
                          <input type="hidden" name="project_id" value={id} />
                          <input type="hidden" name="vendor" value={vendor} />
                          <input name="category" list="cats" placeholder="Category" required style={{ width: 180 }} />
                          <button className="btn small">Save</button>
                        </form>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="card table-wrap">
        <h2>Budget</h2>
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th className="num">Budget</th>
              <th className="num">Committed</th>
              <th className="num">Spent</th>
              <th className="num">% spent</th>
              <th className="num">Left in budget</th>
              <th className="num hide-sm">Drawn</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {budget.rows.map((r) => (
              <tr key={r.id ?? `x-${r.label}`} className={r.id ? "" : "dim"}>
                <td>
                  {r.label}
                  {!r.id ? <div className="small muted">Spent, but not in the budget</div> : null}
                </td>
                <td className="num">{money(r.budget)}</td>
                <td className="num">{money(r.committed)}</td>
                <td className="num">{money(r.actual)}</td>
                <td className="num">{pctOf(r.actual, r.budget)}</td>
                <td className="num" style={r.remaining < 0 ? { color: "var(--bad)" } : undefined}>
                  {money(r.remaining)}
                </td>
                <td className="num hide-sm">{money(r.drawn)}</td>
                <td className="nowrap">
                  {r.id ? (
                    <details>
                      <summary className="small">Edit</summary>
                      <form action={saveBudgetLine} className="stack" style={{ marginTop: 6, minWidth: 220 }}>
                        <input type="hidden" name="project_id" value={id} />
                        <input type="hidden" name="id" value={r.id} />
                        <input name="name" defaultValue={r.label} aria-label="Category" />
                        <label>Budget<input name="budgeted_cost" type="number" step="0.01" defaultValue={r.budget} /></label>
                        <label>Committed<input name="committed_cost" type="number" step="0.01" defaultValue={r.committed} /></label>
                        <button className="btn small">Save</button>
                      </form>
                      <form action={deleteBudgetLine} style={{ marginTop: 6 }}>
                        <input type="hidden" name="project_id" value={id} />
                        <input type="hidden" name="id" value={r.id} />
                        <button className="btn small danger">Delete line</button>
                      </form>
                    </details>
                  ) : (
                    <form action={saveBudgetLine}>
                      <input type="hidden" name="project_id" value={id} />
                      <input type="hidden" name="name" value={r.label} />
                      <button className="btn small">Add to budget</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{money(budget.totals.budget)}</td>
              <td className="num">{money(budget.totals.committed)}</td>
              <td className="num">{money(budget.totals.actual)}</td>
              <td className="num">{pctOf(budget.totals.actual, budget.totals.budget)}</td>
              <td className="num">{money(budget.totals.remaining)}</td>
              <td className="num hide-sm">{money(budget.totals.drawn)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
        <form action={saveBudgetLine} className="row" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="project_id" value={id} />
          <input name="name" placeholder="New category, e.g. Framing labor" required style={{ flex: "2 1 200px" }} />
          <input name="budgeted_cost" type="number" step="0.01" placeholder="Budget" style={{ flex: "1 1 110px" }} />
          <input name="committed_cost" type="number" step="0.01" placeholder="Committed" style={{ flex: "1 1 110px" }} />
          <button className="btn">Add budget line</button>
        </form>
      </section>

      <section className="card">
        <h2>Add a cost</h2>
        <form action={addCost} className="form-grid">
          <input type="hidden" name="project_id" value={id} />
          <label>Date<input name="entry_date" type="date" /></label>
          <label>Vendor<input name="vendor" /></label>
          <label>Invoice #<input name="invoice_no" /></label>
          <label>
            Budget line
            <select name="budget_line_id" defaultValue="">
              <option value="">Not sure yet</option>
              {lines.map((l) => (
                <option key={l.id!} value={l.id!}>{l.label}</option>
              ))}
            </select>
          </label>
          <label className="wide">What it was for<input name="description" /></label>
          <label>Amount ($)<input name="amount" type="number" step="0.01" required /></label>
          <div style={{ alignSelf: "end" }}><button className="btn primary">Add cost</button></div>
        </form>
      </section>

      <section className="card table-wrap">
        <h2>Costs ({costs.length})</h2>
        {costs.length === 0 ? (
          <p className="muted">No costs yet. Add them above or import a Yardi report.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Vendor</th>
                <th>Description</th>
                <th>Category</th>
                <th className="num">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shownCosts.map((c) => (
                <tr key={c.id}>
                  <td className="nowrap">{date(c.entry_date)}</td>
                  <td>{c.vendor ?? <span className="muted">—</span>}</td>
                  <td className="small">{c.description}</td>
                  <td className="small">{c.category}</td>
                  <td className="num">{money(c.amount)}</td>
                  <td>
                    {c.source === "manual" ? (
                      <form action={deleteCost}>
                        <input type="hidden" name="project_id" value={id} />
                        <input type="hidden" name="id" value={c.id} />
                        <button className="btn small danger" aria-label="Delete cost">✕</button>
                      </form>
                    ) : (
                      <span className="small muted">Imported</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!all && costs.length > 100 ? (
          <p style={{ marginTop: 8 }}>
            <Link href={`/projects/${id}/budget?all=1`}>Show all {costs.length} costs</Link>
          </p>
        ) : null}
      </section>
    </>
  );
}
