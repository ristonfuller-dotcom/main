import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { date, localDate, todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { TodoRow } from "@/lib/todo-list";
import { buyerGap, reportedAfter, saleEnd, saleName, warrantyEnd, warrantyStatus, type WarrantySale } from "@/lib/warranty";
import { clientFeaturesOn } from "@/lib/settings";
import { ProjectHeader } from "@/components/ProjectHeader";
import { addWarrantyItems, deleteSale, deleteWarrantyItem, saveSale, saveWarrantyItem, setWarrantyDates, setWarrantyDone } from "../../warranty-actions";

export const metadata = { title: "Warranty" };

type Repair = TodoRow & { owner_added?: boolean; notes?: string | null; reported_on: string | null; done_by_name: string | null; warranty_sale_id: string | null };
type Sub = { id: string; name: string };

/** Who fixes it: the subs who worked on this job come first, with what they did. */
function WhoSelect({ onJob, others, value }: { onJob: (Sub & { work: string })[]; others: Sub[]; value?: string | null }) {
  return (
    <select name="assigned_sub_id" defaultValue={value ?? ""}>
      <option value="">Us</option>
      {onJob.length > 0 && <optgroup label="Worked on this job">{onJob.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.work})</option>)}</optgroup>}
      {others.length > 0 && <optgroup label="Other subs">{others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
    </select>
  );
}

/** Whose unit it is. Only asked once something has been sold. */
function SaleSelect({ sales, value }: { sales: WarrantySale[]; value?: string | null }) {
  if (!sales.length) return null;
  return (
    <label>
      Whose is it
      <select name="warranty_sale_id" defaultValue={value ?? (sales.length === 1 ? sales[0].id : "")}>
        <option value="">Not sold, or shared</option>
        {sales.map((s) => <option key={s.id} value={s.id}>{saleName(s)}</option>)}
      </select>
    </label>
  );
}

function SaleFields({ sale, clients }: { sale?: WarrantySale & { client_id?: string | null }; clients: Sub[] | null }) {
  return (
    <div className="row">
      <label>Unit (blank = whole building)<input name="unit" defaultValue={sale?.unit ?? ""} placeholder="Unit 2" /></label>
      <label>Buyer<input name="buyer" defaultValue={sale?.buyer ?? ""} /></label>
      <label>Closed on<input name="closed_on" type="date" required defaultValue={sale?.closed_on ?? ""} /></label>
      <label>Ends (blank = one year)<input name="ends_on" type="date" defaultValue={sale?.ends_on ?? ""} /></label>
      {clients ? (
        <label>
          Show it in the portal to
          <select name="client_id" defaultValue={sale?.client_id ?? ""}>
            <option value="">Nobody yet</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      ) : null}
    </div>
  );
}

const BADGE = { unset: "punch_list", ahead: "punch_list", on: "signed", over: "declined" } as const;

export default async function WarrantyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  await requireStaff();
  const { id } = await params;
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, warranty_start, warranty_end").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: subs }, { data: contracts }, { data: saleRows }, { data: clientRows }, clientsOn] = await Promise.all([
    supabase.from("todos").select("*").eq("project_id", id).eq("kind", "warranty").order("created_at"),
    supabase.from("subs").select("id, name").order("name"),
    supabase.from("subcontracts").select("sub_id, title").eq("project_id", id).order("created_at"),
    supabase.from("warranty_sales").select("id, unit, buyer, closed_on, ends_on, client_id").eq("project_id", id).order("closed_on"),
    supabase.from("clients").select("id, name").order("name"),
    clientFeaturesOn(),
  ]);
  const clients = clientsOn ? ((clientRows ?? []) as Sub[]) : null;
  const start = (project.warranty_start as string | null) ?? null;
  const today = todayLocal();
  const typedEnd = (project.warranty_end as string | null) ?? null;
  const subsEnd = warrantyEnd(start, typedEnd);
  const status = warrantyStatus(start, subsEnd, today);
  const sales = (saleRows ?? []) as (WarrantySale & { client_id: string | null })[];
  const saleOf = new Map(sales.map((s) => [s.id, s]));
  const all = (rows ?? []) as Repair[];
  const open = all.filter((t) => !t.done_at);
  const fixed = all.filter((t) => t.done_at).sort((a, b) => b.done_at!.localeCompare(a.done_at!));

  const work = new Map<string, string[]>();
  for (const c of (contracts ?? []) as { sub_id: string; title: string }[]) work.set(c.sub_id, [...(work.get(c.sub_id) ?? []), c.title]);
  const allSubs = (subs ?? []) as Sub[];
  const onJob = allSubs.filter((s) => work.has(s.id)).map((s) => ({ ...s, work: work.get(s.id)!.join(", ") }));
  const others = allSubs.filter((s) => !work.has(s.id));
  const subName = new Map(allSubs.map((s) => [s.id, s.name]));

  const ids = (t: Repair) => (
    <>
      <input type="hidden" name="project_id" value={id} />
      <input type="hidden" name="id" value={t.id} />
    </>
  );
  const repair = (t: Repair) => {
    const sale = t.warranty_sale_id ? saleOf.get(t.warranty_sale_id) : null;
    const after = reportedAfter(t.reported_on, subsEnd, sale);
    return (
    <li key={t.id} className={`task-row${t.done_at ? " done" : ""}`}>
      <div className="todo-line">
        <form action={setWarrantyDone}>
          {ids(t)}
          <input type="hidden" name="done" value={t.done_at ? "0" : "1"} />
          <button className={`tick${t.done_at ? " on" : ""}`} title={t.done_at ? "Mark not fixed" : "Fixed"} aria-label={`${t.done_at ? "Mark not fixed" : "Fixed"}: ${t.title}`}>✓</button>
        </form>
        <div className="grow">
          <div className="todo-title">{t.title}</div>
          {t.owner_added && t.notes ? <div className="small" style={{ whiteSpace: "pre-wrap" }}>{t.notes}</div> : null}
          <div className="small muted">
            {[
              sale && saleName(sale),
              t.location,
              t.assigned_sub_id ? `With ${subName.get(t.assigned_sub_id) ?? "a sub"}` : "With us",
              t.reported_on && `Reported ${date(t.reported_on)}${t.owner_added ? " by the buyer" : ""}`,
              t.done_at && `Fixed ${date(localDate(t.done_at))}${t.done_by_name ? ` by ${t.done_by_name}` : ""}`,
            ].filter(Boolean).join(" · ")}
            {after && <> <span className="badge declined">{after}</span></>}
          </div>
        </div>
        {t.due_date && !t.done_at && <span className={`small nowrap todo-when${t.due_date < today ? " late" : ""}`}>Fix by {date(t.due_date)}</span>}
      </div>
      <details className="small">
        <summary>Change</summary>
        <form action={saveWarrantyItem} className="stack" style={{ marginTop: "0.5rem" }}>
          {ids(t)}
          <label>What needs fixing<input name="title" required defaultValue={t.title} /></label>
          <div className="row">
            <label>Where<input name="location" defaultValue={t.location ?? ""} /></label>
            <SaleSelect sales={sales} value={t.warranty_sale_id ?? ""} />
            <label>Who fixes it<WhoSelect onJob={onJob} others={others} value={t.assigned_sub_id} /></label>
            <label>Reported<input name="reported_on" type="date" defaultValue={t.reported_on ?? ""} /></label>
            <label>Fix by<input name="due_date" type="date" defaultValue={t.due_date ?? ""} /></label>
          </div>
          {!t.done_at && <label className="check"><input type="checkbox" name="email_sub" /> Email the sub about this one</label>}
          <div className="row">
            <button className="btn small primary">Save</button>
            <button className="btn small danger" formAction={deleteWarrantyItem} formNoValidate>Delete</button>
          </div>
        </form>
      </details>
    </li>
    );
  };

  return (
    <>
      <ProjectHeader id={id} name={project.name as string} title="Warranty" active="warranty" error={error} ok={ok} />
      <section className="card stack">
        <div className="row">
          <h2 style={{ margin: 0 }}>The subs&apos; year</h2>
          <span className={`badge ${BADGE[status.state]}`}>{status.text}</span>
        </div>
        <form action={setWarrantyDates} className="row">
          <input type="hidden" name="project_id" value={id} />
          <label>Building finished on<input name="warranty_start" type="date" defaultValue={start ?? ""} /></label>
          <label>Ends (blank = one year)<input name="warranty_end" type="date" defaultValue={typedEnd ?? ""} /></label>
          <button className={`btn${start ? "" : " primary"}`} style={{ alignSelf: "end" }}>Save</button>
        </form>
        <p className="small muted" style={{ margin: 0 }}>
          Finished means substantial completion: the whole building was ready to use. Today reminds you in the last 30 days, so you can walk it while the subs still owe the fixes.
        </p>
      </section>

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Buyers</h2>
        {sales.length === 0 && <p className="muted" style={{ margin: 0 }}>Nothing sold. Keeping the building? Skip this.</p>}
        {sales.map((s) => {
          const st = warrantyStatus(s.closed_on, saleEnd(s), today);
          const gap = buyerGap(subsEnd, s);
          return (
            <div key={s.id} className="task-row">
              <div className="row">
                <strong>{saleName(s)}</strong>
                <span className={`badge ${BADGE[st.state]}`}>{st.text}</span>
              </div>
              <div className="small muted">Closed {date(s.closed_on)}{s.client_id && clients ? ` · ${clients.find((c) => c.id === s.client_id)?.name ?? "The buyer"} sees these dates in their portal and can report problems` : ""}</div>
              {gap && <div className="small late">{gap}</div>}
              <details className="small">
                <summary>Change</summary>
                <form action={saveSale} className="stack" style={{ marginTop: "0.5rem" }}>
                  <input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={s.id} />
                  <SaleFields sale={s} clients={clients} />
                  <div className="row">
                    <button className="btn small primary">Save</button>
                    <button className="btn small danger" formAction={deleteSale} formNoValidate>Delete</button>
                  </div>
                </form>
              </details>
            </div>
          );
        })}
        <details>
          <summary>Add a sale</summary>
          <form action={saveSale} className="stack" style={{ marginTop: "0.5rem" }}>
            <input type="hidden" name="project_id" value={id} />
            <SaleFields clients={clients} />
            <p className="small muted" style={{ margin: 0 }}>A buyer&apos;s year starts the day they close. Add one per unit if units sell separately.{clients ? " Pick who sees it and that buyer gets a Warranty page in the owner portal. Add them under More > Clients first, and invite them from there." : ""}</p>
            <div><button className="btn primary">Add sale</button></div>
          </form>
        </details>
      </section>

      <form action={addWarrantyItems} className="card stack">
        <h2 style={{ margin: 0 }}>Add a repair</h2>
        <input type="hidden" name="project_id" value={id} />
        <label>What needs fixing, one per line<textarea name="titles" rows={2} required placeholder="Kitchen faucet drips" /></label>
        <div className="row">
          <label>Where<input name="location" placeholder="Kitchen" /></label>
          <SaleSelect sales={sales} />
          <label>Who fixes it<WhoSelect onJob={onJob} others={others} /></label>
          <label>Reported<input name="reported_on" type="date" defaultValue={today} /></label>
          <label>Fix by<input name="due_date" type="date" /></label>
        </div>
        <label className="check"><input type="checkbox" name="email_sub" defaultChecked /> If it&apos;s a sub, email them now (one email for the whole list)</label>
        <div><button className="btn primary">Add</button></div>
      </form>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>To fix <span className="muted small">{open.length}</span></h2>
        {open.length ? <ul className="todos">{open.map(repair)}</ul> : <p className="muted">{all.length ? "Everything is fixed." : "No repairs yet."}</p>}
        <p className="small muted" style={{ marginBottom: 0 }}>
          If you pay for a repair, put it on a repairs account in QuickBooks, not a building one. It then stays out of what the job cost to build.
        </p>
      </section>
      {fixed.length > 0 && (
        <details className="card">
          <summary><strong>Fixed ({fixed.length})</strong></summary>
          <ul className="todos">{fixed.map(repair)}</ul>
        </details>
      )}
    </>
  );
}
