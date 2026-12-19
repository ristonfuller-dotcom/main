import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { clientChooseSelection } from "../../actions";

export const metadata = { title: "Selections" };

type Sel = { id: string; category: string; item: string; allowance: number; due_date: string | null; status: string; chosen_option_id: string | null; client_notes: string | null };
type Opt = { id: string; selection_id: string; name: string; price: number; notes: string | null; link: string | null };

export default async function ClientSelections({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; saved?: string }> }) {
  const { id } = await params;
  const { error, saved } = await searchParams;
  const supabase = await createClient();
  // Row-level security: only this client's own project and its selections.
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const { data: rows } = await supabase.from("selections").select("*").eq("project_id", id).order("sort").order("created_at");
  const sels = (rows ?? []) as Sel[];
  const { data: optRows } = sels.length
    ? await supabase.from("selection_options").select("*").in("selection_id", sels.map((s) => s.id)).order("sort").order("price")
    : { data: [] };
  const opts = new Map<string, Opt[]>();
  for (const o of (optRows ?? []) as Opt[]) opts.set(o.selection_id, [...(opts.get(o.selection_id) ?? []), o]);

  return (
    <>
      <div className="crumbs"><Link href="/portal/selections">Selections</Link> / {project.name as string}</div>
      <h1>Selections</h1>
      {error && <p className="error">{error}</p>}
      {saved && <p className="success">Saved. We&apos;ll confirm your pick.</p>}
      <p className="muted small">Each item has an allowance in your contract. Picking something above it adds the difference; below it gives you a credit. We confirm each pick with a change order if the price moves.</p>
      {sels.length === 0 && <p className="muted">Nothing to pick yet.</p>}
      {sels.map((s) => {
        const list = opts.get(s.id) ?? [];
        const locked = s.status === "approved";
        return (
          <section key={s.id} className="card stack">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0 }}>{s.category}: {s.item}</h2>
              <span className={`badge ${s.status}`}>{locked ? "Confirmed" : s.chosen_option_id ? "Picked" : "Waiting on you"}</span>
            </div>
            <p className="small muted" style={{ margin: 0 }}>Allowance {money(s.allowance)}{s.due_date ? ` · please pick by ${date(s.due_date)}` : ""}</p>
            {list.length === 0 ? <p className="muted small">Options coming soon.</p> : (
              <form action={clientChooseSelection} className="stack">
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="selection_id" value={s.id} />
                {list.map((o) => {
                  const diff = Number(o.price) - Number(s.allowance);
                  return (
                    <label key={o.id} className="row" style={{ alignItems: "flex-start" }}>
                      <input type="radio" name="option_id" value={o.id} defaultChecked={o.id === s.chosen_option_id} disabled={locked} required />
                      <span>
                        <strong>{o.name}</strong> {money(o.price)}{" "}
                        <span className="small muted">{diff === 0 ? "(on allowance)" : `(${money(Math.abs(diff))} ${diff > 0 ? "over" : "under"})`}</span>
                        {o.notes && <div className="small">{o.notes}</div>}
                        {o.link && <div className="small"><a href={o.link} target="_blank" rel="noreferrer noopener">See it</a></div>}
                      </span>
                    </label>
                  );
                })}
                {!locked && (
                  <>
                    <label>Note for us (optional)<input name="notes" defaultValue={s.client_notes ?? ""} /></label>
                    <div><button className="btn primary">Save my pick</button></div>
                  </>
                )}
              </form>
            )}
          </section>
        );
      })}
    </>
  );
}
