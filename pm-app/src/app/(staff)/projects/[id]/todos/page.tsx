import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { todoTree, type TodoRow } from "@/lib/todo-list";
import { requireStaff } from "@/lib/auth";
import { WaitingCard } from "@/components/WaitingCard";
import { ProjectHeader } from "@/components/ProjectHeader";
import { addTodo, deleteTodo, toggleTodo } from "../../field-actions";

export const metadata = { title: "To-dos" };

type Todo = TodoRow & { done_by_name: string | null; owner_shown?: boolean; owner_added?: boolean };

export default async function TodosPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string; show?: string }> }) {
  const me = await requireStaff();
  const { id } = await params;
  const { error, show, ok } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: subs }] = await Promise.all([
    supabase.from("todos").select("*").eq("project_id", id).order("created_at"),
    supabase.from("subs").select("id, name").order("name"),
  ]);
  const all = (rows ?? []) as Todo[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const today = todayLocal();
  const showDone = show === "all";

  const list = (kind: "todo" | "punch", heading: string) => {
    const items = all.filter((t) => t.kind === kind);
    const open = items.filter((t) => !t.done_at);
    // Subtasks go right under their main task.
    const shown = showDone ? items : open;
    const depth = new Map<string, boolean>();
    const visible = todoTree(shown).flatMap((n) => {
      n.kids.forEach((k) => depth.set(k.id, true));
      return [n.item, ...n.kids] as Todo[];
    });
    return (
      <section className="card">
        <h2 style={{ marginTop: 0 }}>{heading} <span className="muted small">{open.length} open of {items.length}</span></h2>
        {visible.length === 0 ? <p className="muted">{items.length ? "All done." : "Nothing here yet."}</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th></th><th>Item</th><th>Where</th><th>Who</th><th>Due</th><th></th></tr></thead>
              <tbody>
                {visible.map((t) => (
                  <tr key={t.id} className={t.done_at ? "done-row" : ""}>
                    <td>
                      <form action={toggleTodo}>
                        <input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={t.id} />
                        <input type="hidden" name="done" value={t.done_at ? "0" : "1"} />
                        <button className="btn small" title={t.done_at ? "Mark not done" : "Mark done"}>{t.done_at ? "Undo" : "Done"}</button>
                      </form>
                    </td>
                    <td className={depth.has(t.id) ? "todo-under" : undefined}>{t.title}{t.owner_shown ? <div className="small muted">{t.owner_added ? "The owner added this to the walk-through list" : "On the owner's walk-through list"}</div> : null}{t.done_at && <div className="small muted">Done {date(t.done_at)}{t.done_by_name ? ` by ${t.done_by_name}` : ""}</div>}</td>
                    <td className="small">{t.location ?? ""}</td>
                    <td className="small">{t.assigned_sub_id ? subName.get(t.assigned_sub_id) : "Us"}</td>
                    <td className={`nowrap small${t.due_date && !t.done_at && t.due_date < today ? " error" : ""}`}>{date(t.due_date)}</td>
                    <td>
                      <form action={deleteTodo}>
                        <input type="hidden" name="project_id" value={id} /><input type="hidden" name="id" value={t.id} />
                        <button className="btn small danger" aria-label="Delete">×</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    );
  };

  return (
    <>
      <ProjectHeader
        id={id}
        name={project.name as string}
        title="To-dos and punch list"
        active="todos"
        error={error} ok={ok}
        actions={<div className="row"><Link className="btn small" href={`/list?job=${id}`}>Main tasks and subtasks</Link><a className="btn small" href={`/projects/${id}/todos${showDone ? "" : "?show=all"}`}>{showDone ? "Hide done items" : "Show done items"}</a></div>}
      />
      <form action={addTodo} className="card stack">
        <h2 style={{ margin: 0 }}>Add items</h2>
        <input type="hidden" name="project_id" value={id} />
        <label>One item per line<textarea name="titles" rows={3} required placeholder={"Touch up paint by front door\nReplace cracked outlet cover"} /></label>
        <div className="row">
          <label>List
            <select name="kind" defaultValue="todo"><option value="todo">To-do</option><option value="punch">Punch list</option></select>
          </label>
          <label>Where<input name="location" placeholder="Unit 2 kitchen" /></label>
          <label>Who
            <select name="assigned_sub_id" defaultValue="">
              <option value="">Us</option>
              {(subs ?? []).map((s) => <option key={s.id as string} value={s.id as string}>{s.name as string}</option>)}
            </select>
          </label>
          <label>Due<input name="due_date" type="date" /></label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>A sub you assign sees the item in their portal and can mark it done.</p>
        <div><button className="btn primary">Add</button></div>
      </form>
      <WaitingCard projectId={id} meId={me.id} />
      {list("todo", "To-dos")}
      {list("punch", "Punch list")}
    </>
  );
}
