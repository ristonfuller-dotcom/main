import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { EQUIPMENT_CATEGORIES, EQUIPMENT_COLUMNS, EQUIPMENT_STATUS_LABEL, daysSince, daysText, type Equipment } from "@/lib/equipment";
import { addEquipment, moveEquipment } from "./actions";

export const metadata = { title: "Equipment" };

export default async function EquipmentPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string; to?: string; retired?: string; q?: string }>;
}) {
  const { ok, error, to, retired, q } = await searchParams;
  const supabase = await createClient();
  const [{ data: rows }, { data: projects }] = await Promise.all([
    supabase.from("equipment").select(EQUIPMENT_COLUMNS).order("name"),
    supabase.from("projects").select("id, name, status").order("name"),
  ]);
  const all = (rows ?? []) as Equipment[];
  const jobs = ((projects ?? []) as { id: string; name: string; status: string }[]);
  const openJobs = jobs.filter((j) => !["lost", "done"].includes(j.status));
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const today = todayLocal();
  const search = (q ?? "").trim().toLowerCase();
  const shown = all
    .filter((e) => retired === "1" || e.status !== "retired")
    .filter((e) => !search || [e.name, e.category, e.tag, e.serial].some((v) => (v ?? "").toLowerCase().includes(search)));
  const active = all.filter((e) => e.status !== "retired");
  const count = (list: Equipment[]) => list.length;

  // Yard first, then each job that has something.
  const groups: { key: string; title: string; href?: string; items: Equipment[] }[] = [
    { key: "yard", title: "In the yard", items: shown.filter((e) => !e.project_id) },
    ...[...new Set(shown.filter((e) => e.project_id).map((e) => e.project_id as string))]
      .map((id) => ({ key: id, title: jobName.get(id) ?? "Job", href: `/projects/${id}`, items: shown.filter((e) => e.project_id === id) }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Equipment</h1>
          <div className="small muted">Spider boxes, temp power, heaters, fencing and other gear we own: where it is and since when.</div>
        </div>
      </div>
      {ok && <p className="success">{ok}</p>}
      {error && <p className="error">{error}</p>}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Items</div><div className="value">{count(active)}</div></div>
        <div className="stat"><div className="label">In the yard</div><div className="value">{count(active.filter((e) => !e.project_id))}</div></div>
        <div className="stat"><div className="label">Out on jobs</div><div className="value">{count(active.filter((e) => e.project_id))}</div></div>
        <div className="stat">
          <div className="label">Needs repair</div>
          <div className={`value${active.some((e) => e.status === "repair") ? " late" : ""}`}>{count(active.filter((e) => e.status === "repair"))}</div>
        </div>
      </div>

      <details className="card" open={all.length === 0}>
        <summary>Add equipment</summary>
        <form action={addEquipment} className="stack" style={{ marginTop: "0.75rem" }}>
          <div className="form-grid">
            <label>What is it<input name="name" required placeholder="Spider box 50A" /></label>
            <label>
              Kind
              <input name="category" list="equipment-kinds" placeholder="Spider box" />
              <datalist id="equipment-kinds">{EQUIPMENT_CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label>Our ID number<input name="tag" placeholder="SB-03" /></label>
            <label>Serial number<input name="serial" /></label>
            <label>How many<input name="quantity" type="number" min="1" step="1" defaultValue={1} /></label>
            <label>
              Where is it now
              <select name="project_id" defaultValue="">
                <option value="">In the yard</option>
                {openJobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
              </select>
            </label>
            <label>Since<input name="since" type="date" defaultValue={today} /></label>
            <label>Photo<input name="photos" type="file" multiple accept="image/*,application/pdf" /></label>
            <label className="wide">Notes<textarea name="notes" placeholder="Condition, what's with it (cords, keys), anything to know" /></label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            Things that move together (40 fence panels, 10 barricades) can be one line with a count.
          </p>
          <div><button className="btn primary">Add</button></div>
        </form>
      </details>

      {all.length > 0 && (
        <form className="row" style={{ margin: "0.5rem 0" }}>
          <input name="q" defaultValue={q ?? ""} placeholder="Search name, kind, ID or serial" aria-label="Search" style={{ flex: "1 1 240px" }} />
          {retired === "1" && <input type="hidden" name="retired" value="1" />}
          <button className="btn">Search</button>
          <Link className="small" href={retired === "1" ? "/equipment" : "/equipment?retired=1"}>{retired === "1" ? "Hide retired" : "Show retired"}</Link>
        </form>
      )}

      {all.length > 0 && (
        <form action={moveEquipment}>
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Move equipment</h2>
            <p className="small muted" style={{ marginTop: 0 }}>Tick the items below, pick where they&apos;re going, and press Move.</p>
            <div className="row">
              <label>
                To
                <select name="to" required defaultValue={to ?? ""}>
                  <option value="" disabled>Pick a job or the yard</option>
                  <option value="yard">Back to the yard</option>
                  {openJobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
                </select>
              </label>
              <label>On<input name="moved_on" type="date" defaultValue={today} /></label>
              <label style={{ flex: "1 1 200px" }}>Note<input name="note" placeholder="Optional, e.g. picked up by Mike" /></label>
              <button className="btn primary" style={{ alignSelf: "flex-end" }}>Move</button>
            </div>
          </section>

          {groups.map((g) => (
            <section key={g.key} className="card">
              <h2 style={{ marginTop: 0 }}>
                {g.href ? <Link href={g.href}>{g.title}</Link> : g.title}
                <span className="muted small" style={{ fontWeight: 400 }}> · {count(g.items)}</span>
              </h2>
              {g.items.length === 0 ? (
                <p className="muted small" style={{ margin: 0 }}>Nothing here.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th style={{ width: 32 }}></th><th>Item</th><th>Kind</th><th>ID</th><th className="right">Qty</th><th>Here since</th><th>Condition</th></tr>
                    </thead>
                    <tbody>
                      {g.items.map((e) => (
                        <tr key={e.id}>
                          <td><input type="checkbox" name="ids" value={e.id} aria-label={`Move ${e.name}`} disabled={e.status === "retired"} /></td>
                          <td><Link href={`/equipment/${e.id}`}>{e.name}</Link></td>
                          <td className="small">{e.category ?? ""}</td>
                          <td className="small nowrap">{e.tag ?? ""}</td>
                          <td className="right">{e.quantity}</td>
                          <td className="nowrap small">
                            {date(e.since)}
                            {e.project_id ? <span className="muted"> · {daysText(daysSince(e.since, today))}</span> : null}
                          </td>
                          <td>
                            <span className={e.status === "repair" ? "late" : e.status === "retired" ? "muted" : ""}>{EQUIPMENT_STATUS_LABEL[e.status]}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ))}
        </form>
      )}
    </>
  );
}
