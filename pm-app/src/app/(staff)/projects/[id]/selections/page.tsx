import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { ProjectHeader } from "@/components/ProjectHeader";
import { addOption, addSelection, approveSelection, chooseForClient, deleteOption, deleteSelection, reopenSelection } from "../../field-actions";

export const metadata = { title: "Selections" };

type Sel = { id: string; category: string; item: string; allowance: number; due_date: string | null; status: string; chosen_option_id: string | null; client_notes: string | null; chosen_at: string | null; change_order_id: string | null };
type Opt = { id: string; selection_id: string; name: string; price: number; notes: string | null; link: string | null };
const STATUS: Record<string, string> = { open: "Waiting on a pick", chosen: "Picked, needs approval", approved: "Approved" };

export default async function SelectionsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, client_id").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: company }] = await Promise.all([
    supabase.from("selections").select("*").eq("project_id", id).order("sort").order("created_at"),
    supabase.from("company_settings").select("default_markup_pct").maybeSingle(),
  ]);
  const markup = Number(company?.default_markup_pct ?? 0);
  const sels = (rows ?? []) as Sel[];
  const { data: optRows } = sels.length
    ? await supabase.from("selection_options").select("*").in("selection_id", sels.map((s) => s.id)).order("sort").order("price")
    : { data: [] };
  const opts = new Map<string, Opt[]>();
  for (const o of (optRows ?? []) as Opt[]) opts.set(o.selection_id, [...(opts.get(o.selection_id) ?? []), o]);
  const hid = (extra: Record<string, string>) => (
    <><input type="hidden" name="project_id" value={id} />{Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}</>
  );
  let totalOver = 0;
  for (const s of sels) {
    const o = (opts.get(s.id) ?? []).find((x) => x.id === s.chosen_option_id);
    if (o) totalOver += Number(o.price) - Number(s.allowance);
  }

  return (
    <>
      <ProjectHeader id={id} name={project.name as string} title="Selections" active="selections" error={error} />
      <p className="muted small">
        {project.client_id ? "The client sees these in their portal and picks an option. " : "No client login on this job, so pick for them here. "}
        You approve each pick. If it is over or under the allowance you can start a change order for the difference in one click.
        {sels.length > 0 && <> Picks so far are <strong>{money(Math.abs(totalOver))} {totalOver >= 0 ? "over" : "under"}</strong> the allowances.</>}
      </p>
      {sels.map((s) => {
        const list = opts.get(s.id) ?? [];
        const chosen = list.find((o) => o.id === s.chosen_option_id);
        const diff = chosen ? Number(chosen.price) - Number(s.allowance) : 0;
        return (
          <section key={s.id} className="card stack">
            <div className="page-head" style={{ margin: 0 }}>
              <h2 style={{ margin: 0 }}>{s.category}: {s.item}</h2>
              <span className={`badge ${s.status}`}>{STATUS[s.status]}</span>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Allowance {money(s.allowance)}{s.due_date ? ` · pick by ${date(s.due_date)}` : ""}
              {chosen && <> · picked <strong>{chosen.name}</strong> {diff === 0 ? "(on allowance)" : `(${money(Math.abs(diff))} ${diff > 0 ? "over" : "under"})`}</>}
              {s.client_notes && <> · client note: “{s.client_notes}”</>}
            </p>
            {list.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Option</th><th className="num">Price</th><th>Notes</th><th></th></tr></thead>
                  <tbody>
                    {list.map((o) => (
                      <tr key={o.id}>
                        <td>{o.id === s.chosen_option_id ? <strong>✓ {o.name}</strong> : o.name}{o.link && <> · <a href={o.link} target="_blank" rel="noreferrer noopener">link</a></>}</td>
                        <td className="num">{money(o.price)}</td>
                        <td className="small">{o.notes ?? ""}</td>
                        <td className="row">
                          {s.status !== "approved" && o.id !== s.chosen_option_id && (
                            <form action={chooseForClient}>{hid({ selection_id: s.id, option_id: o.id })}<button className="btn small">Pick this</button></form>
                          )}
                          {s.status !== "approved" && (
                            <form action={deleteOption}>{hid({ id: o.id })}<button className="btn small danger" aria-label="Delete option">×</button></form>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {s.status !== "approved" && (
              <form action={addOption} className="row">
                {hid({ selection_id: s.id })}
                <input name="name" required placeholder="Option, e.g. Quartz, white" aria-label="Option" />
                <input name="price" type="number" step="0.01" required placeholder="Price" style={{ width: 110 }} aria-label="Price" />
                <input name="notes" placeholder="Notes" aria-label="Notes" />
                <input name="link" type="url" placeholder="https://… (optional)" aria-label="Link" />
                <button className="btn small">Add option</button>
              </form>
            )}
            <div className="row">
              {s.status === "chosen" && (
                <form action={approveSelection} className="row">
                  {hid({ id: s.id })}
                  {diff !== 0 && (
                    <>
                      <label className="small"><input type="checkbox" name="make_co" value="1" defaultChecked /> Start a change order for the {money(Math.abs(diff))} {diff > 0 ? "over" : "credit"}</label>
                      {diff > 0 && (
                        <label className="small row" style={{ flexDirection: "row", gap: 4 }}>
                          plus markup
                          <input name="markup_pct" type="number" step="0.5" min="0" max="100" defaultValue={markup} style={{ width: 64 }} aria-label="Markup %" />%
                          <span className="muted">= {money(Math.round(diff * (1 + markup / 100) * 100) / 100)} to the client</span>
                        </label>
                      )}
                    </>
                  )}
                  <button className="btn small primary">Approve pick</button>
                </form>
              )}
              {s.status === "approved" && (
                <>
                  {s.change_order_id && <a className="btn small" href={`/projects/${id}/change-orders/${s.change_order_id}`}>See its change order</a>}
                  <form action={reopenSelection}>{hid({ id: s.id })}<button className="btn small">Reopen</button></form>
                </>
              )}
              <details>
                <summary className="small">Delete</summary>
                <form action={deleteSelection}>{hid({ id: s.id })}<button className="btn small danger">Delete this selection</button></form>
              </details>
            </div>
          </section>
        );
      })}
      <form action={addSelection} className="card stack">
        <h2 style={{ margin: 0 }}>Add a selection</h2>
        <input type="hidden" name="project_id" value={id} />
        <div className="row">
          <label>Category<input name="category" required placeholder="Countertops" /></label>
          <label>Item<input name="item" required placeholder="Kitchen counters" /></label>
          <label>Allowance<input name="allowance" type="number" step="0.01" placeholder="0" style={{ width: 120 }} /></label>
          <label>Pick by<input name="due_date" type="date" /></label>
        </div>
        <div><button className="btn primary">Add selection</button></div>
      </form>
    </>
  );
}
