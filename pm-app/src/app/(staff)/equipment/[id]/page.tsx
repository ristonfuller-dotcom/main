import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { EQUIPMENT_CATEGORIES, EQUIPMENT_COLUMNS, EQUIPMENT_STATUS_LABEL, daysSince, daysText, type Equipment } from "@/lib/equipment";
import { deleteEquipment, deleteEquipmentPhoto, duplicateEquipment, moveEquipment, saveEquipment, uploadEquipmentPhotos } from "../actions";

export const metadata = { title: "Equipment" };

type Move = { id: string; from_project_id: string | null; to_project_id: string | null; moved_on: string; note: string | null };

export default async function EquipmentItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string; edit?: string }>;
}) {
  const { id } = await params;
  const { ok, error, edit } = await searchParams;
  const supabase = await createClient();
  const { data: row } = await supabase.from("equipment").select(EQUIPMENT_COLUMNS).eq("id", id).maybeSingle();
  if (!row) notFound();
  const e = row as Equipment;
  const [{ data: moves }, { data: projects }, { data: photos }] = await Promise.all([
    supabase.from("equipment_moves").select("id, from_project_id, to_project_id, moved_on, note").eq("equipment_id", id).order("moved_on", { ascending: false }),
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("documents").select("id, file_name, content_type, created_at").eq("equipment_id", id).order("created_at", { ascending: false }),
  ]);
  const jobs = (projects ?? []) as { id: string; name: string; status: string }[];
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const where = (pid: string | null) => (pid ? jobName.get(pid) ?? "a job" : "The yard");
  const today = todayLocal();
  const back = `/equipment/${id}`;

  return (
    <>
      <div className="crumbs"><Link href="/equipment">Equipment</Link></div>
      <div className="page-head">
        <div>
          <h1>{e.name}{e.quantity > 1 ? <span className="muted"> × {e.quantity}</span> : null}</h1>
          <div className="row small muted">
            {e.category ? <span>{e.category}</span> : null}
            {e.tag ? <span>ID {e.tag}</span> : null}
            {e.serial ? <span>Serial {e.serial}</span> : null}
            <span className={e.status === "repair" ? "late" : ""}>{EQUIPMENT_STATUS_LABEL[e.status]}</span>
          </div>
        </div>
        <form action={duplicateEquipment}>
          <input type="hidden" name="id" value={e.id} />
          <button className="btn" title="Make a new item with the same details">Duplicate</button>
        </form>
      </div>
      {ok && <p className="success">{ok}</p>}
      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>
          {e.project_id ? <>On <Link href={`/projects/${e.project_id}`}>{where(e.project_id)}</Link></> : "In the yard"}
        </h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Since {date(e.since)}
          {e.project_id ? ` (${daysText(daysSince(e.since, today))})` : ""}
        </p>
        {e.status !== "retired" && (
          <form action={moveEquipment} className="row">
            <input type="hidden" name="ids" value={e.id} />
            <input type="hidden" name="back" value={back} />
            <label>
              Move to
              <select name="to" required defaultValue="">
                <option value="" disabled>Pick a job or the yard</option>
                {e.project_id ? <option value="yard">Back to the yard</option> : null}
                {jobs.filter((j) => !["lost", "done"].includes(j.status) && j.id !== e.project_id).map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
              </select>
            </label>
            <label>On<input name="moved_on" type="date" defaultValue={today} /></label>
            <label style={{ flex: "1 1 200px" }}>Note<input name="note" placeholder="Optional" /></label>
            <button className="btn primary" style={{ alignSelf: "flex-end" }}>Move</button>
          </form>
        )}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Photos</h2>
        {photos && photos.length > 0 ? (
          <div className="row" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
            {photos.map((p) => (
              <div key={p.id as string} className="stack" style={{ gap: 4 }}>
                <a href={`/files/${p.id}`} target="_blank" rel="noopener noreferrer">
                  {String(p.content_type).startsWith("image/") && p.content_type !== "image/heic" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/files/${p.id}`} alt={p.file_name as string} style={{ width: 160, height: 120, objectFit: "cover", borderRadius: 6 }} />
                  ) : (
                    <>📄 {p.file_name as string}</>
                  )}
                </a>
                <form action={deleteEquipmentPhoto}>
                  <input type="hidden" name="id" value={e.id} /><input type="hidden" name="doc_id" value={p.id as string} />
                  <button className="btn small danger">Remove</button>
                </form>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small">No photos yet.</p>
        )}
        <form action={uploadEquipmentPhotos} className="row" style={{ marginTop: "0.5rem" }}>
          <input type="hidden" name="id" value={e.id} />
          <input type="file" name="photos" multiple accept="image/*,application/pdf" aria-label="Photos" />
          <button className="btn small">Upload</button>
        </form>
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Where it&apos;s been</h2>
        {!moves || moves.length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>No moves yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>From</th><th>To</th><th>Note</th></tr></thead>
              <tbody>
                {(moves as Move[]).map((m) => (
                  <tr key={m.id}>
                    <td className="nowrap">{date(m.moved_on)}</td>
                    <td>{where(m.from_project_id)}</td>
                    <td>{where(m.to_project_id)}</td>
                    <td className="small">{m.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <details className="card" open={edit === "1"}>
        <summary>Edit details (name, ID, condition)</summary>
        <form action={saveEquipment} className="stack" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={e.id} />
          <div className="form-grid">
            <label>What is it<input name="name" required defaultValue={e.name} autoFocus={edit === "1"} /></label>
            <label>
              Kind
              <input name="category" list="equipment-kinds" defaultValue={e.category ?? ""} />
              <datalist id="equipment-kinds">{EQUIPMENT_CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label>Our ID number<input name="tag" defaultValue={e.tag ?? ""} /></label>
            <label>Serial number<input name="serial" defaultValue={e.serial ?? ""} /></label>
            <label>How many<input name="quantity" type="number" min="1" step="1" defaultValue={e.quantity} /></label>
            <label>
              Condition
              <select name="status" defaultValue={e.status}>
                {Object.entries(EQUIPMENT_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="wide">Notes<textarea name="notes" defaultValue={e.notes ?? ""} /></label>
          </div>
          <div><button className="btn primary">Save</button></div>
        </form>
      </details>

      <details className="card">
        <summary>Delete</summary>
        <form action={deleteEquipment} className="stack" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={e.id} />
          <p className="small muted" style={{ margin: 0 }}>Sold it or scrapped it? Set Condition to Retired to keep its history. Delete only if it was added by mistake.</p>
          <label className="check"><input type="checkbox" name="confirm" /> Delete this item, its photos and its history</label>
          <div><button className="btn danger">Delete</button></div>
        </form>
      </details>
    </>
  );
}
