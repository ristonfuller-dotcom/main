import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { waitTag } from "@/lib/email-track";
import { dueText, waitingState, type WaitingItem } from "@/lib/waiting";
import { WaitingFields } from "../WaitingFields";
import { addNote, deleteWaiting, handOff, setWaitingDone, updateWaiting } from "../actions";

export const metadata = { title: "Waiting on" };

type Note = { id: string; body: string; by_name: string | null; created_at: string };

export default async function WaitingItemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const me = await requireStaff();
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase.from("waiting_items").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const item = data as WaitingItem & { done_by_name: string | null };
  const [{ data: notes }, { data: profiles }, { data: projects }] = await Promise.all([
    supabase.from("waiting_item_notes").select("id, body, by_name, created_at").eq("item_id", id).order("created_at", { ascending: false }),
    supabase.from("profiles").select("id, email, full_name, role").in("role", ["owner", "crew"]),
    supabase.from("projects").select("id, name, status").order("name"),
  ]);
  const people = ((profiles ?? []) as { id: string; email: string; full_name: string | null }[]).map((p) => ({ id: p.id, name: p.full_name || p.email }));
  const owner = people.find((p) => p.id === item.owner_id);
  const jobs = ((projects ?? []) as { id: string; name: string; status: string }[]).filter((j) => (j.status !== "done" && j.status !== "lost") || j.id === item.project_id);
  const job = jobs.find((j) => j.id === item.project_id);
  const today = todayLocal();
  const st = waitingState(item.due_date, today, todayLocal(3));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small"><Link href="/list">← To-do list</Link></div>
          <h1 style={{ marginBottom: 0 }}>{item.title}</h1>
          <div className="small">
            {item.done_at ? <span className="muted">Done {date(item.done_at)}{item.done_by_name ? ` by ${item.done_by_name}` : ""}</span> : (
              <>
                <strong>{owner ? `${owner.name} has it` : "Nobody has it yet"}</strong>
                {" · "}<span className={st === "late" || st === "today" ? "late" : ""}>{dueText(item.due_date, today)}</span>
              </>
            )}
            {job && <> · <Link href={`/projects/${job.id}`}>{job.name}</Link></>}
          </div>
        </div>
        <form action={setWaitingDone}>
          <input type="hidden" name="id" value={item.id} /><input type="hidden" name="done" value={item.done_at ? "0" : "1"} />
          <button className={`btn${item.done_at ? "" : " primary"}`}>{item.done_at ? "Reopen" : "✓ Mark done"}</button>
        </form>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="grid-2">
        <section className="card stack">
          {item.details && <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{item.details}</p>}
          {item.email_state && (
            <div>
              <span className="wait-tag">{waitTag(item.email_state)}</span>
              <span className="small">{item.email_from}{item.email_at ? `, newest email ${date(item.email_at)}` : ""}</span>
              {item.email_subject && <div className="small muted">{item.email_subject}</div>}
              {item.link && <a className="btn primary" style={{ marginTop: "0.5rem" }} href={item.link} target="_blank" rel="noreferrer noopener">Open the email ↗</a>}
            </div>
          )}
          <div className="small">
            {item.waiting_for && <div><strong>Who needs it:</strong> {item.waiting_for}</div>}
            {item.contact && <div><strong>Contact:</strong> {item.contact}</div>}
            {item.link && !item.email_state && <div><strong>Original:</strong> <a href={item.link} target="_blank" rel="noreferrer noopener">open the email or page ↗</a></div>}
          </div>
          {!item.done_at && (
            <form action={handOff} className="stack">
              <input type="hidden" name="id" value={item.id} />
              <strong>Hand it off</strong>
              <div className="row">
                <select name="owner_id" aria-label="New owner">
                  {people.filter((p) => p.id !== item.owner_id).sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id)).map((p) => <option key={p.id} value={p.id}>{p.id === me.id ? `Me (${p.name})` : p.name}</option>)}
                </select>
                <button className="btn">Hand off</button>
              </div>
              <input name="note" placeholder="Note for them (optional): the deed is in the Northrim closing file" aria-label="Note" />
            </form>
          )}
        </section>

        <section className="card">
          <h2 style={{ marginTop: 0 }}>History</h2>
          <form action={addNote} className="row" style={{ marginBottom: "0.5rem" }}>
            <input type="hidden" name="id" value={item.id} />
            <input name="note" placeholder="Add an update: called Emily, left a voicemail" aria-label="Update" style={{ flex: 1 }} />
            <button className="btn small">Add</button>
          </form>
          <ul className="needs">
            {((notes ?? []) as Note[]).map((n) => (
              <li key={n.id}><span className="small muted">{date(n.created_at)}{n.by_name ? ` · ${n.by_name}` : ""}</span><div style={{ whiteSpace: "pre-wrap" }}>{n.body}</div></li>
            ))}
          </ul>
        </section>
      </div>

      <details style={{ marginTop: "1rem" }}>
        <summary>Edit</summary>
        <form action={updateWaiting} className="card stack">
          <input type="hidden" name="id" value={item.id} />
          <WaitingFields item={item} people={people} jobs={jobs} />
          <div className="row"><button className="btn primary">Save</button></div>
        </form>
        <form action={deleteWaiting} style={{ marginTop: "0.5rem" }}>
          <input type="hidden" name="id" value={item.id} />
          <button className="btn small danger">Delete this item</button>
        </form>
      </details>
    </>
  );
}
