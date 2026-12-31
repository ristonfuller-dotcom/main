import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { localDate, todayLocal } from "@/lib/format";
import { shortDue, sortWaiting, type WaitingItem } from "@/lib/waiting";
import { dueBy } from "@/lib/today";
import { byDate, byDay, matches, nextDay, searchTree, todoTree, type TodoNode, type TodoRow } from "@/lib/todo-list";
import { orderWhy } from "@/lib/order-ahead";
import { AddTodos, TodoItem } from "@/components/TodoItem";
import { AddSwitch } from "@/components/AddSwitch";
import { OutlookNote } from "@/components/OutlookNote";
import { WaitingRow } from "@/components/WaitingRow";
import { WaitingFields } from "../waiting/WaitingFields";
import { addWaiting } from "../waiting/actions";

export const metadata = { title: "To-do list" };

type Job = { id: string; name: string; status: string };

type Waiting = WaitingItem & { created_at: string };

/**
 * The whole to-do list on its own page: every open item, by job or by day. Our own
 * to-dos (main tasks and subtasks) and the "Waiting on" items, which have an owner
 * who gets emailed, sit side by side.
 */
export default async function ListPage({ searchParams }: { searchParams: Promise<{ view?: string; job?: string; q?: string; show?: string; error?: string }> }) {
  const me = await requireStaff();
  const sp = await searchParams;
  const view = sp.view === "day" ? "day" : "job";
  const job = sp.job ?? "";
  const q = sp.q ?? "";
  // waiting = only the Waiting on items, mine = the ones I have, email = the ones that are emails.
  const show = sp.show === "waiting" || sp.show === "mine" || sp.show === "email" ? sp.show : "";
  const supabase = await createClient();
  const today = todayLocal();
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  const [openQ, kidsQ, doneQ, projects, subs, waitQ, waitDoneQ, profiles] = await Promise.all([
    supabase.from("todos").select("*").is("done_at", null).order("created_at"),
    // Finished subtasks stay under their main task until it's finished too.
    supabase.from("todos").select("*").not("parent_id", "is", null).order("created_at"),
    supabase.from("todos").select("*").gte("done_at", since).order("done_at", { ascending: false }),
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("subs").select("id, name"),
    supabase.from("waiting_items").select("*").is("done_at", null).order("created_at"),
    supabase.from("waiting_items").select("*").gte("done_at", show ? "2000-01-01T00:00:00Z" : since).order("done_at", { ascending: false }).limit(50),
    supabase.from("profiles").select("id, email, full_name").in("role", ["owner", "crew"]),
  ]);
  const failed = openQ.error ?? kidsQ.error ?? doneQ.error ?? waitQ.error ?? waitDoneQ.error;
  const jobs = (projects.data ?? []) as Job[];
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const subNames = Object.fromEntries(((subs.data ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));

  const open = (openQ.data ?? []) as TodoRow[];
  // Things to order ahead say which schedule task they're for.
  const orderTasks = [...new Set(open.map((t) => t.needed_for_task_id).filter((x): x is string => !!x))];
  const { data: forTasks } = orderTasks.length ? await supabase.from("schedule_tasks").select("id, name, start_date").in("id", orderTasks) : { data: [] };
  const taskFor = new Map(((forTasks ?? []) as { id: string; name: string; start_date: string | null }[]).map((t) => [t.id, t]));
  const openIds = new Set(open.map((t) => t.id));
  const title = new Map(open.map((t) => [t.id, t.title]));
  const doneKids = ((kidsQ.data ?? []) as TodoRow[]).filter((t) => t.done_at && openIds.has(t.parent_id!));
  const doneToday = ((doneQ.data ?? []) as TodoRow[]).filter((t) => localDate(t.done_at!) === today && !(t.parent_id && openIds.has(t.parent_id)));

  const people = ((profiles.data ?? []) as { id: string; email: string; full_name: string | null }[]).map((p) => ({ id: p.id, name: p.full_name || p.email }));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  const ownerOf = (w: Waiting) => (w.owner_id ? (w.owner_id === me.id ? "You" : personName.get(w.owner_id) ?? "Someone") : null);
  const waitOpen = sortWaiting((waitQ.data ?? []) as Waiting[]);

  const kidCount = new Map<string, { done: number; all: number }>();
  for (const t of [...open, ...doneKids]) {
    if (!t.parent_id) continue;
    const c = kidCount.get(t.parent_id) ?? { done: 0, all: 0 };
    kidCount.set(t.parent_id, { done: c.done + (t.done_at ? 1 : 0), all: c.all + 1 });
  }
  const mains = open
    .filter((t) => !t.parent_id && !t.assigned_sub_id && !t.lead_weeks)
    .map((t) => ({ id: t.id, title: t.title, project_id: t.project_id, hasKids: kidCount.has(t.id) }));
  const pickJobs = jobs.filter((j) => (j.status !== "done" && j.status !== "lost") || [...open, ...waitOpen].some((t) => t.project_id === j.id)).map(({ id, name }) => ({ id, name }));

  const onJob = (t: { project_id: string | null }) => !job || (job === "none" ? !t.project_id : t.project_id === job);
  const nodes = show ? [] : searchTree(todoTree([...open, ...doneKids].filter(onJob)), q);
  const isMine = (w: Waiting) => w.owner_id === me.id;
  const inShow = (w: Waiting) => (show !== "mine" || isMine(w)) && (show !== "email" || !!w.email_state);
  const waitShown = (w: Waiting) =>
    onJob(w) && inShow(w) && (!q.trim() || matches(q, w.title, w.details, w.waiting_for, w.contact, w.email_from, w.email_subject, ownerOf(w)));
  const waits = waitOpen.filter(waitShown);
  const waitDone = ((waitDoneQ.data ?? []) as Waiting[]).filter((w) => waitShown(w) && (show || localDate(w.done_at!) === today));

  // What the job links count: everything the Show filter lets through.
  const counted = show ? waitOpen.filter(inShow) : [...open, ...waitOpen];
  const jobKeys = [...pickJobs.map((j) => j.id), null].filter((id) => counted.some((t) => t.project_id === id) || job === (id ?? "none"));
  const label = (id: string | null) => (id ? jobName.get(id) ?? "Job" : "General");
  const href = (o: { view?: string; job?: string; show?: string }) => {
    const u = new URLSearchParams();
    const v = o.view ?? view;
    const j = o.job ?? job;
    if (v === "day") u.set("view", "day");
    if (j) u.set("job", j);
    const s = o.show ?? show;
    if (s) u.set("show", s);
    if (q) u.set("q", q);
    return `/list${u.size ? `?${u}` : ""}`;
  };

  const shared = { jobs: pickJobs, mains, subNames, today };
  const extras = (t: TodoRow) => ({
    why: t.lead_weeks ? orderWhy(t, taskFor.get(t.needed_for_task_id ?? "")) : undefined,
    count: kidCount.get(t.id),
    loose: mains.filter((m) => m.id !== t.id && !m.hasKids && m.project_id === t.project_id).map(({ id, title }) => ({ id, title })),
  });
  const waitRow = (w: Waiting, jobLabel?: string) => (
    <WaitingRow key={w.id} id={w.id} title={w.title} owner={ownerOf(w)} waitingFor={w.waiting_for} due={w.due_date ? shortDue(w.due_date, today) : "No due date"} late={!!w.due_date && w.due_date <= today} done={!!w.done_at} job={jobLabel} emailState={w.email_state} emailLink={w.link} />
  );
  const groups: { key: string; name: React.ReactNode; count: number; body: React.ReactNode }[] =
    view === "job"
      ? jobKeys.flatMap((id) => {
          const mine = nodes.filter((n) => n.item.project_id === id);
          const wait = waits.filter((w) => w.project_id === id);
          if (!mine.length && !wait.length) return [];
          const count = wait.length + mine.reduce((s, n: TodoNode) => s + [n.item, ...n.kids].filter((t) => !t.done_at).length, 0);
          return [{
            key: id ?? "none", count,
            name: id ? <Link href={`/projects/${id}/todos`}>{label(id)}</Link> : label(id),
            // Soonest first, with a Waiting on item ahead of our own on the same day.
            body: [
              ...wait.map((w) => ({ day: w.due_date, el: waitRow(w) })),
              ...mine.map((n) => ({ day: nextDay(n), el: <TodoItem key={n.item.id} item={n.item} kids={n.kids} {...shared} {...extras(n.item)} /> })),
            ].sort((a, b) => byDate(a.day, b.day)).map((r) => r.el),
          }];
        })
      : byDay(
          [
            ...waits.map((w) => ({ day: w.due_date, el: waitRow(w, label(w.project_id)) })),
            ...nodes.flatMap((n) => [n.item, ...n.kids]).filter((t) => !t.done_at).map((t) => ({
              day: dueBy(t),
              el: <TodoItem key={t.id} item={t} {...shared} {...extras(t)} jobName={label(t.project_id)} mainTitle={t.parent_id ? title.get(t.parent_id) : undefined} />,
            })),
          ], today, todayLocal(7)).map((g) => ({
          key: g.label, name: g.label, count: g.rows.length,
          body: g.rows.map((r) => r.el),
        }));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>To-do list</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>{open.length + waitOpen.length} open: {open.length} to do, {waitOpen.length} waiting on</p>
        </div>
        <div className="row">
          <div className="todo-switch" role="group" aria-label="Group the list">
            <Link href={href({ view: "job" })} scroll={false} aria-current={view === "job" ? "true" : undefined}>By job</Link>
            <Link href={href({ view: "day" })} scroll={false} aria-current={view === "day" ? "true" : undefined}>By day</Link>
          </div>
          <Link href="/today/done" className="btn small">Done items</Link>
        </div>
      </div>
      {sp.error && <p className="error">{sp.error}</p>}
      {failed && <p className="error">Couldn&apos;t load the list: {failed.message}</p>}

      {/* Emails get here on their own, so the list comes first. */}
      {show !== "email" && <AddSwitch
        key={`${job} ${show}`}
        start={show ? "waiting" : "todo"}
        todo={<AddTodos jobs={pickJobs} mains={mains} job={job === "none" ? "" : job} />}
        waiting={
          <form action={addWaiting} className="card stack">
            <p className="small muted" style={{ margin: 0 }}>For things an agency, bank, engineer or anyone outside needs from us, or we need from them. The owner gets an email when it&apos;s handed to them, the day before it&apos;s due, and every morning it&apos;s late.</p>
            <input type="hidden" name="back" value={href({})} />
            <WaitingFields people={people} jobs={pickJobs} defaultOwner={me.id} defaultJob={job === "none" ? "" : job} />
            <div><button className="btn primary">Add</button></div>
          </form>
        }
      />}

      {show === "email" && <OutlookNote userId={me.id} />}

      <nav className="todo-jobs todo-show" aria-label="Show">
        <Link href={href({ show: "" })} scroll={false} aria-current={!show ? "true" : undefined}>Everything</Link>
        <Link href={href({ show: "waiting" })} scroll={false} aria-current={show === "waiting" ? "true" : undefined}>Waiting on <span>{waitOpen.length}</span></Link>
        <Link href={href({ show: "mine" })} scroll={false} aria-current={show === "mine" ? "true" : undefined}>Waiting on, mine <span>{waitOpen.filter(isMine).length}</span></Link>
        <Link href={href({ show: "email" })} scroll={false} aria-current={show === "email" ? "true" : undefined}>Emails <span>{waitOpen.filter((w) => w.email_state).length}</span></Link>
      </nav>

      <div className="todo-filters">
        <nav className="todo-jobs" aria-label="Show one job">
          <Link href={href({ job: "" })} scroll={false} aria-current={!job ? "true" : undefined}>All jobs <span>{counted.length}</span></Link>
          {jobKeys.map((id) => (
            <Link key={id ?? "none"} href={href({ job: id ?? "none" })} scroll={false} aria-current={job === (id ?? "none") ? "true" : undefined}>
              {label(id)} <span>{counted.filter((t) => t.project_id === id).length}</span>
            </Link>
          ))}
        </nav>
        <form method="get" className="row">
          {view === "day" && <input type="hidden" name="view" value="day" />}
          {job && <input type="hidden" name="job" value={job} />}
          {show && <input type="hidden" name="show" value={show} />}
          <input key={q} name="q" defaultValue={q} placeholder="Search the list" aria-label="Search the list" />
          <button className="btn">Search</button>
        </form>
      </div>

      {groups.length === 0 && <p className="muted">{q ? `Nothing open matches "${q}".` : show === "email" ? "No emails waiting on an answer." : "Nothing open here."}</p>}
      {groups.map((g) => (
        <section key={g.key} className="card">
          <h2 className={g.key === "Late" ? "late" : undefined} style={{ margin: 0 }}>{g.name} <span className="small muted">{g.count}</span></h2>
          <ul className="todos">{g.body}</ul>
        </section>
      ))}
      {show && waitDone.length > 0 && (
        <details className="card">
          <summary>Done ({waitDone.length})</summary>
          <ul className="todos">{waitDone.map((w) => waitRow(w, label(w.project_id)))}</ul>
        </details>
      )}
      {!show && doneToday.length + waitDone.length > 0 && !q && !job && (
        <details className="card">
          <summary>Done today ({doneToday.length + waitDone.length})</summary>
          <ul className="todos">{waitDone.map((w) => waitRow(w, label(w.project_id)))}{doneToday.map((t) => <TodoItem key={t.id} item={t} {...shared} jobName={label(t.project_id)} />)}</ul>
        </details>
      )}
    </>
  );
}
