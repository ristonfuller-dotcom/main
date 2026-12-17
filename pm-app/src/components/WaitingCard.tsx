import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { todayLocal } from "@/lib/format";
import { shortDue, sortWaiting, waitingState, type WaitingItem } from "@/lib/waiting";

/**
 * Open "Waiting on" items, for Today (every job) or one job's overview.
 * Late and due-today items are red. Hidden on a job with nothing open.
 */
export async function WaitingCard({ projectId, meId }: { projectId?: string; meId: string }) {
  const supabase = await createClient();
  let q = supabase.from("waiting_items").select("id, project_id, title, owner_id, waiting_for, due_date, done_at").is("done_at", null);
  if (projectId) q = q.eq("project_id", projectId);
  const [{ data }, { data: profiles }, { data: projects }] = await Promise.all([
    q,
    supabase.from("profiles").select("id, email, full_name").in("role", ["owner", "crew"]),
    projectId ? Promise.resolve({ data: [] }) : supabase.from("projects").select("id, name"),
  ]);
  const items = sortWaiting((data ?? []) as WaitingItem[]);
  if (projectId && !items.length) return null;
  const name = new Map(((profiles ?? []) as { id: string; email: string; full_name: string | null }[]).map((p) => [p.id, p.full_name || p.email]));
  const jobName = new Map(((projects ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  const today = todayLocal();
  const in3 = todayLocal(3);
  const href = projectId ? `/waiting?job=${projectId}` : "/waiting";
  return (
    <section className="card">
      <div className="page-head" style={{ margin: 0 }}>
        <h2 style={{ margin: 0 }}>Waiting on <span className="small muted">{items.length}</span></h2>
        <Link href={href} className="btn small">{items.length ? "Open list / add" : "Add one"}</Link>
      </div>
      {items.length === 0 ? <p className="muted small">Nothing waiting on an agency, bank or anyone outside.</p> : (
        <ul className="needs">
          {items.map((i) => {
            const st = waitingState(i.due_date, today, in3);
            const who = i.owner_id ? (i.owner_id === meId ? "You" : name.get(i.owner_id) ?? "?") : "Nobody";
            return (
              <li key={i.id} className={st === "late" || st === "today" || !i.owner_id ? "bad" : ""}>
                <Link href={`/waiting/${i.id}`}>
                  <strong>{who}:</strong> {i.title} · {shortDue(i.due_date, today)}
                  {i.waiting_for ? ` · for ${i.waiting_for}` : ""}
                  {!projectId && i.project_id ? ` (${jobName.get(i.project_id)})` : ""}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
