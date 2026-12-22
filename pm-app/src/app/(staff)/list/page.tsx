import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { localDate, todayLocal } from "@/lib/format";
import { byDay, searchTree, todoTree, type TodoNode, type TodoRow } from "@/lib/todo-list";
import { AddTodos, TodoItem } from "@/components/TodoItem";

export const metadata = { title: "To-do list" };

type Job = { id: string; name: string; status: string };

/** The whole to-do list on its own page: every open item, by job or by day, with main tasks and subtasks. */
export default async function ListPage({ searchParams }: { searchParams: Promise<{ view?: string; job?: string; q?: string }> }) {
  await requireStaff();
  const sp = await searchParams;
  const view = sp.view === "day" ? "day" : "job";
  const job = sp.job ?? "";
  const q = sp.q ?? "";
  const supabase = await createClient();
  const today = todayLocal();
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  const [openQ, kidsQ, doneQ, projects, subs] = await Promise.all([
    supabase.from("todos").select("*").is("done_at", null).order("created_at"),
    // Finished subtasks stay under their main task until it's finished too.
    supabase.from("todos").select("*").not("parent_id", "is", null).order("created_at"),
    supabase.from("todos").select("*").gte("done_at", since).order("done_at", { ascending: false }),
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("subs").select("id, name"),
  ]);
  const failed = openQ.error ?? kidsQ.error ?? doneQ.error;
  const jobs = (projects.data ?? []) as Job[];
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const subNames = Object.fromEntries(((subs.data ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));

  const open = (openQ.data ?? []) as TodoRow[];
  const openIds = new Set(open.map((t) => t.id));
  const title = new Map(open.map((t) => [t.id, t.title]));
  const doneKids = ((kidsQ.data ?? []) as TodoRow[]).filter((t) => t.done_at && openIds.has(t.parent_id!));
  const doneToday = ((doneQ.data ?? []) as TodoRow[]).filter((t) => localDate(t.done_at!) === today && !(t.parent_id && openIds.has(t.parent_id)));

  const kidCount = new Map<string, { done: number; all: number }>();
  for (const t of [...open, ...doneKids]) {
    if (!t.parent_id) continue;
    const c = kidCount.get(t.parent_id) ?? { done: 0, all: 0 };
    kidCount.set(t.parent_id, { done: c.done + (t.done_at ? 1 : 0), all: c.all + 1 });
  }
  const mains = open
    .filter((t) => !t.parent_id && !t.assigned_sub_id)
    .map((t) => ({ id: t.id, title: t.title, project_id: t.project_id, hasKids: kidCount.has(t.id) }));
  const pickJobs = jobs.filter((j) => (j.status !== "done" && j.status !== "lost") || open.some((t) => t.project_id === j.id)).map(({ id, name }) => ({ id, name }));

  const onJob = (t: TodoRow) => !job || (job === "none" ? !t.project_id : t.project_id === job);
  const nodes = searchTree(todoTree([...open, ...doneKids].filter(onJob)), q);

  const jobKeys = [...pickJobs.map((j) => j.id), null].filter((id) => open.some((t) => t.project_id === id));
  const label = (id: string | null) => (id ? jobName.get(id) ?? "Job" : "General");
  const href = (o: { view?: string; job?: string }) => {
    const u = new URLSearchParams();
    const v = o.view ?? view;
    const j = o.job ?? job;
    if (v === "day") u.set("view", "day");
    if (j) u.set("job", j);
    if (q) u.set("q", q);
    return `/list${u.size ? `?${u}` : ""}`;
  };

  const shared = { jobs: pickJobs, mains, subNames, today };
  const extras = (t: TodoRow) => ({
    count: kidCount.get(t.id),
    loose: mains.filter((m) => m.id !== t.id && !m.hasKids && m.project_id === t.project_id).map(({ id, title }) => ({ id, title })),
  });
  const groups: { key: string; name: React.ReactNode; count: number; body: React.ReactNode }[] =
    view === "job"
      ? jobKeys.flatMap((id) => {
          const mine = nodes.filter((n) => n.item.project_id === id);
          if (!mine.length) return [];
          const count = mine.reduce((s, n: TodoNode) => s + [n.item, ...n.kids].filter((t) => !t.done_at).length, 0);
          return [{
            key: id ?? "none", count,
            name: id ? <Link href={`/projects/${id}/todos`}>{label(id)}</Link> : label(id),
            body: mine.map((n) => <TodoItem key={n.item.id} item={n.item} kids={n.kids} {...shared} {...extras(n.item)} />),
          }];
        })
      : byDay(nodes.flatMap((n) => [n.item, ...n.kids]).filter((t) => !t.done_at), today, todayLocal(7)).map((g) => ({
          key: g.label, name: g.label, count: g.rows.length,
          body: g.rows.map((t) => <TodoItem key={t.id} item={t} {...shared} {...extras(t)} jobName={label(t.project_id)} mainTitle={t.parent_id ? title.get(t.parent_id) : undefined} />),
        }));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>To-do list</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>{open.length} open item{open.length === 1 ? "" : "s"} across every job</p>
        </div>
        <div className="row">
          <div className="todo-switch" role="group" aria-label="Group the list">
            <Link href={href({ view: "job" })} scroll={false} aria-current={view === "job" ? "true" : undefined}>By job</Link>
            <Link href={href({ view: "day" })} scroll={false} aria-current={view === "day" ? "true" : undefined}>By day</Link>
          </div>
          <Link href="/today/done" className="btn small">Done items</Link>
        </div>
      </div>
      {failed && <p className="error">Couldn&apos;t load the list: {failed.message}</p>}

      <AddTodos key={job} jobs={pickJobs} mains={mains} job={job === "none" ? "" : job} />

      <div className="todo-filters">
        <nav className="todo-jobs" aria-label="Show one job">
          <Link href={href({ job: "" })} scroll={false} aria-current={!job ? "true" : undefined}>All <span>{open.length}</span></Link>
          {jobKeys.map((id) => (
            <Link key={id ?? "none"} href={href({ job: id ?? "none" })} scroll={false} aria-current={job === (id ?? "none") ? "true" : undefined}>
              {label(id)} <span>{open.filter((t) => t.project_id === id).length}</span>
            </Link>
          ))}
        </nav>
        <form method="get" className="row">
          {view === "day" && <input type="hidden" name="view" value="day" />}
          {job && <input type="hidden" name="job" value={job} />}
          <input key={q} name="q" defaultValue={q} placeholder="Search the list" aria-label="Search the list" />
          <button className="btn">Search</button>
        </form>
      </div>

      {groups.length === 0 && <p className="muted">{q ? `Nothing open matches "${q}".` : "Nothing open here."}</p>}
      {groups.map((g) => (
        <section key={g.key} className="card">
          <h2 className={g.key === "Late" ? "late" : undefined} style={{ margin: 0 }}>{g.name} <span className="small muted">{g.count}</span></h2>
          <ul className="todos">{g.body}</ul>
        </section>
      ))}
      {doneToday.length > 0 && !q && !job && (
        <details className="card">
          <summary>Done today ({doneToday.length})</summary>
          <ul className="todos">{doneToday.map((t) => <TodoItem key={t.id} item={t} {...shared} jobName={label(t.project_id)} />)}</ul>
        </details>
      )}
    </>
  );
}
