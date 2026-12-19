import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { costsByRow, loadBudget, rowKey } from "@/lib/budget";
import { ExpandRow } from "@/components/ExpandRow";
import { date, money } from "@/lib/format";
import { round2 } from "@/lib/estimate-math";
import { COST_GROUPS, GROUP_HELP, SUGGESTED_CATEGORIES, costGroup } from "@/lib/cost-groups";
import { addCost, deleteBudgetLine, deleteCost, saveBudgetLine, setVendorCategory } from "../../budget-actions";
import { ProjectTabs } from "../ProjectTabs";
import { ProjectedFinal } from "@/components/ProjectedFinal";
import { BASIS_HELP } from "@/lib/forecast";

export const metadata = { title: "Budget and costs" };

type Cost = {
  id: string;
  budget_line_id: string | null;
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
  searchParams: Promise<{
    error?: string;
    ok?: string;
    imported?: string;
    all?: string;
    total?: string;
    left_out?: string;
    dups?: string;
  }>;
}) {
  const { id } = await params;
  const { error, imported, all, total, left_out, dups, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase
    .from("projects")
    .select("id, name, number, square_feet")
    .eq("id", id)
    .maybeSingle();
  if (!project) notFound();

  const [budget, { data: costRows }, { data: costDocs }] = await Promise.all([
    loadBudget(supabase, id),
    supabase.from("cost_entries").select("*").eq("project_id", id).order("entry_date", { ascending: false }),
    supabase.from("documents").select("id, cost_entry_id, file_name").eq("project_id", id),
  ]);
  const costs = (costRows ?? []) as Cost[];
  const byRow = costsByRow(budget.rows, costs);
  const docsByCost = new Map<string, { id: string; file_name: string }[]>();
  for (const d of (costDocs ?? []) as { id: string; cost_entry_id: string | null; file_name: string }[]) {
    if (!d.cost_entry_id) continue;
    docsByCost.set(d.cost_entry_id, [...(docsByCost.get(d.cost_entry_id) ?? []), d]);
  }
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
  const groupTotals = new Map<string, number>();
  for (const r of budget.rows) {
    const g = costGroup(r.label);
    groupTotals.set(g, (groupTotals.get(g) ?? 0) + r.actual);
  }
  const groups = COST_GROUPS.map((g) => ({ g, total: round2(groupTotals.get(g) ?? 0) })).filter((x) => x.total !== 0);
  const allCategories = [...new Set([...categories, ...SUGGESTED_CATEGORIES])].sort();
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
        <div className="stat">
          <div className="label">Budget</div>
          <div className="value">{money(budget.totals.budget)}</div>
        </div>
        <div className="stat">
          <div className="label">Committed</div>
          <div className="value">{money(budget.totals.committed)}</div>
        </div>
        <div className="stat">
          <div className="label">Spent</div>
          <div className="value">{money(budget.totals.actual)}</div>
        </div>
        <div className="stat">
          <div className="label">Drawn</div>
          <div className="value">{money(budget.totals.drawn)}</div>
        </div>
        <div className="stat">
          <div className="label">Spent per sq ft</div>
          <div className="value">{sf ? money(round2(budget.totals.actual / sf)) : "—"}</div>
        </div>
      </div>

      <ProjectedFinal f={budget.forecast} jobDone={budget.jobDone} sf={sf} />

      {unsorted.size ? (
        <section className="card">
          <h2>Sort these vendors</h2>
          <p className="small muted">
            These costs couldn&apos;t be placed in a category. Pick one for each vendor. It&apos;s remembered for future
            imports.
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

      {groups.length ? (
        <section className="card table-wrap">
          <h2>Cost by type</h2>
          <p className="small muted">Every category falls under one type, so you can see what the building itself cost apart from land, the loan and running the site.</p>
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th className="num">Spent</th>
                <th className="num">Per sq ft</th>
                <th className="num">% of total</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(({ g, total }) => (
                <tr key={g}>
                  <td>
                    <strong>{g}</strong>
                    <div className="small muted">{GROUP_HELP[g]}</div>
                  </td>
                  <td className="num">{money(total)}</td>
                  <td className="num">{sf ? money(round2(total / sf)) : "—"}</td>
                  <td className="num">{pctOf(total, budget.totals.actual)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      <section className="card table-wrap">
        <h2>Budget</h2>
        <p className="small muted">
          Click a line to see every bill that makes it up. <strong>Projected</strong> is what the line will cost when
          it&apos;s done. When a trade is finished and no more bills are coming, open Edit and tick &quot;Finished&quot;.
        </p>
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th className="num">Budget</th>
              <th className="num hide-sm">Committed</th>
              <th className="num">Spent</th>
              <th className="num hide-sm">% spent</th>
              <th className="num hide-sm">Left in budget</th>
              <th className="num">Projected</th>
              <th className="num hide-sm">Drawn</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {budget.rows.map((r) => {
              const bills = byRow.get(rowKey(r)) ?? [];
              return (
                <ExpandRow
                  key={rowKey(r)}
                  className={r.id ? "" : "dim"}
                  colSpan={9}
                  disabled={!bills.length}
                  label={
                    <>
                      {r.label}
                      {bills.length ? <span className="small muted"> ({bills.length})</span> : null}
                      {!r.id ? (
                        <div className="small muted">
                          {r.openOnContracts !== null ? "Left to bill on contracts made without a budget line" : "Spent, but not in the budget"}
                        </div>
                      ) : null}
                    </>
                  }
                  detail={<BillsBreakdown bills={bills} docs={docsByCost} />}
                  cells={
                    <>
                      <td className="num">{money(r.budget)}</td>
                      <td className="num hide-sm">{money(r.committed)}</td>
                      <td className="num">{money(r.actual)}</td>
                      <td className="num hide-sm">{pctOf(r.actual, r.budget)}</td>
                      <td className="num hide-sm" style={r.remaining < 0 ? { color: "var(--bad)" } : undefined}>
                        {money(r.remaining)}
                      </td>
                      <td
                        className="num"
                        title={BASIS_HELP[r.basis]}
                        style={r.budget > 0 && r.projected - r.budget >= 1 ? { color: "var(--bad)", fontWeight: 700 } : undefined}
                      >
                        {money(r.projected)}
                        <span className="basis">
                          {r.basis === "finished"
                            ? budget.jobDone
                              ? "job done"
                              : "finished"
                            : r.toCome >= 1
                              ? `${money(r.toCome)} to come`
                              : r.basis === "contract"
                                ? "contract billed"
                                : ""}
                        </span>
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
                              <label>
                                Budget
                                <input name="budgeted_cost" type="number" step="0.01" defaultValue={r.budget} />
                              </label>
                              <label>
                                Committed
                                <input name="committed_cost" type="number" step="0.01" defaultValue={r.committed} />
                              </label>
                              <input type="hidden" name="has_finished" value="1" />
                              <label className="row" style={{ gap: 6 }}>
                                <input type="checkbox" name="finished" defaultChecked={r.finished} style={{ width: "auto" }} />
                                Finished: no more bills coming
                              </label>
                              <button className="btn small">Save</button>
                            </form>
                            <form action={deleteBudgetLine} style={{ marginTop: 6 }}>
                              <input type="hidden" name="project_id" value={id} />
                              <input type="hidden" name="id" value={r.id} />
                              <button className="btn small danger">Delete line</button>
                            </form>
                          </details>
                        ) : r.openOnContracts !== null ? null : (
                          <form action={saveBudgetLine}>
                            <input type="hidden" name="project_id" value={id} />
                            <input type="hidden" name="name" value={r.label} />
                            <button className="btn small">Add to budget</button>
                          </form>
                        )}
                      </td>
                    </>
                  }
                />
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{money(budget.totals.budget)}</td>
              <td className="num hide-sm">{money(budget.totals.committed)}</td>
              <td className="num">{money(budget.totals.actual)}</td>
              <td className="num hide-sm">{pctOf(budget.totals.actual, budget.totals.budget)}</td>
              <td className="num hide-sm">{money(budget.totals.remaining)}</td>
              <td className="num">{money(budget.totals.projected)}</td>
              <td className="num hide-sm">{money(budget.totals.drawn)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
        <form action={saveBudgetLine} className="row" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="project_id" value={id} />
          <input name="name" placeholder="New category, e.g. Framing labor" required style={{ flex: "2 1 200px" }} />
          <input name="budgeted_cost" type="number" step="0.01" placeholder="Budget" style={{ flex: "1 1 110px" }} />
          <input
            name="committed_cost"
            type="number"
            step="0.01"
            placeholder="Committed"
            style={{ flex: "1 1 110px" }}
          />
          <button className="btn">Add budget line</button>
        </form>
      </section>

      <section className="card">
        <h2>Add a cost</h2>
        <form action={addCost} className="form-grid">
          <input type="hidden" name="project_id" value={id} />
          <label>
            Date
            <input name="entry_date" type="date" />
          </label>
          <label>
            Vendor
            <input name="vendor" />
          </label>
          <label>
            Invoice #<input name="invoice_no" />
          </label>
          <label>
            Budget line
            <select name="budget_line_id" defaultValue="">
              <option value="">Not sure yet</option>
              {lines.map((l) => (
                <option key={l.id!} value={l.id!}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Or category
            <input name="category" list="all-cats" placeholder="e.g. Loan Interest" />
            <datalist id="all-cats">
              {allCategories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          <label className="wide">
            What it was for
            <input name="description" />
          </label>
          <label>
            Amount ($)
            <input name="amount" type="number" step="0.01" required />
          </label>
          <div style={{ alignSelf: "end" }}>
            <button className="btn primary">Add cost</button>
          </div>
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
                        <button className="btn small danger" aria-label="Delete cost">
                          ✕
                        </button>
                      </form>
                    ) : (
                      <details>
                        <summary className="small muted">Imported</summary>
                        <form action={deleteCost}>
                          <input type="hidden" name="project_id" value={id} />
                          <input type="hidden" name="id" value={c.id} />
                          <button className="btn small danger" aria-label="Delete imported cost">
                            Delete
                          </button>
                        </form>
                      </details>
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

/** The bills behind one budget line: totals by vendor, then every bill. */
function BillsBreakdown({ bills, docs }: { bills: Cost[]; docs: Map<string, { id: string; file_name: string }[]> }) {
  const vendors = new Map<string, { total: number; count: number }>();
  for (const b of bills) {
    const v = vendors.get(b.vendor ?? "No vendor") ?? { total: 0, count: 0 };
    v.total += Number(b.amount);
    v.count += 1;
    vendors.set(b.vendor ?? "No vendor", v);
  }
  const total = round2(bills.reduce((s, b) => s + Number(b.amount), 0));
  const sorted = [...bills].sort((a, b) => (a.entry_date ?? "").localeCompare(b.entry_date ?? ""));
  return (
    <>
      {vendors.size > 1 ? (
        <div className="vendor-sums">
          {[...vendors.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .map(([v, x]) => (
              <span key={v}>
                <strong>{v}</strong> {money(round2(x.total))} <span className="muted">({x.count})</span>
              </span>
            ))}
        </div>
      ) : null}
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Vendor</th>
            <th>Invoice #</th>
            <th>What it was for</th>
            <th className="num">Amount</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {sorted.map((b) => (
            <tr key={b.id}>
              <td className="nowrap">{date(b.entry_date)}</td>
              <td>{b.vendor ?? <span className="muted">—</span>}</td>
              <td className="small">{b.invoice_no}</td>
              <td className="small">{b.description}</td>
              <td className="num">{money(b.amount)}</td>
              <td className="small nowrap">
                {(docs.get(b.id) ?? []).map((d) => (
                  <a
                    key={d.id}
                    href={`/files/${d.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ marginRight: 6 }}
                  >
                    📄 PDF
                  </a>
                ))}
                <span className="muted">{SOURCE[b.source] ?? ""}</span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4}>
              {bills.length} bill{bills.length > 1 ? "s" : ""}
            </td>
            <td className="num">{money(total)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </>
  );
}

const SOURCE: Record<string, string> = {
  manual: "Added by hand",
  sub_invoice: "Sub invoice",
  yardi_payee_ledger: "Yardi",
  yardi_job_cost: "Yardi report",
};
