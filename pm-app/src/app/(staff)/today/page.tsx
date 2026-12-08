import Link from "next/link";
import { jobProgress, type ProgressTask } from "@/lib/schedule";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";
import { date, localDate, money, PROJECT_STATUS_LABEL, todayLocal, type ProjectStatus } from "@/lib/format";
import { JobPicker } from "@/components/JobPicker";
import { guessJob } from "@/lib/guess-job";
import { carryAll, deleteItem, moveItem, quickAdd, setDone, setJob } from "./actions";

export const metadata = { title: "Today" };

type Todo = { id: string; project_id: string | null; kind: string; title: string; location: string | null; assigned_sub_id: string | null; due_date: string | null; planned_for: string | null; done_at: string | null; created_at: string };
type Task = { id: string; project_id: string; name: string; start_date: string; end_date: string; status: string; sub_id: string | null };
type R = Record<string, unknown>;

const ACTIVE: ProjectStatus[] = ["signed", "active", "punch_list"];
const usd = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
const dayName = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const me = await requireStaff();
  const { error } = await searchParams;
  const supabase = await createClient();
  const today = todayLocal();
  const in3 = todayLocal(3);
  const in30 = todayLocal(30);

  // Open items, plus ones finished since yesterday (for "Done today").
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  const [projects, openTodos, doneTodos, tasks, subInv, sels, scopes, bids, cos, cinv, draws, subs, contracts, totals] = await Promise.all([
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("todos").select("*").is("done_at", null).order("created_at"),
    supabase.from("todos").select("*").gte("done_at", since).order("created_at"),
    supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, status, sub_id, percent_complete").order("start_date"),
    supabase.from("sub_invoices").select("id, amount, status").in("status", ["submitted", "approved"]),
    supabase.from("selections").select("id, project_id, item, status, due_date").neq("status", "approved"),
    supabase.from("scopes").select("id, project_id, title, bid_due, status").eq("status", "bidding"),
    supabase.from("sub_bids").select("scope_id, status").eq("status", "submitted"),
    supabase.from("change_orders").select("id, project_id, number, title, status, sent_at").eq("status", "sent"),
    supabase.from("client_invoices").select("id, project_id, number, due_date, status").eq("status", "sent"),
    supabase.from("draws").select("id, project_id, number, status, submitted_at").eq("status", "submitted"),
    supabase.from("subs").select("id, name, insurance_expires, workers_comp_expires, workers_comp_exempt, w9_received"),
    supabase.from("subcontracts").select("id, sub_id, project_id, title, sent_at"),
    // Budget, spent and last daily log per job, added up by the database.
    supabase.from("project_totals").select("project_id, budgeted, spent, last_log"),
  ]);
  const jobs = (projects.data ?? []) as { id: string; name: string; status: ProjectStatus }[];
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const subName = new Map(((subs.data ?? []) as R[]).map((s) => [s.id as string, s.name as string]));
  const open = (openTodos.data ?? []) as Todo[];
  const mine = open.filter((t) => !t.assigned_sub_id);
  const dueBy = (t: Todo) => t.planned_for ?? t.due_date;
  const list = mine.filter((t) => dueBy(t) && dueBy(t)! <= today).sort((a, b) => dueBy(a)!.localeCompare(dueBy(b)!));
  const carried = list.filter((t) => dueBy(t)! < today);
  const upcoming = mine.filter((t) => dueBy(t) && dueBy(t)! > today).sort((a, b) => dueBy(a)!.localeCompare(dueBy(b)!));
  const someday = mine.filter((t) => !dueBy(t));
  const doneToday = ((doneTodos.data ?? []) as Todo[]).filter((t) => t.done_at && localDate(t.done_at) === today);
  const subsLate = open.filter((t) => t.assigned_sub_id && t.due_date && t.due_date < today);

  const everyTask = (tasks.data ?? []) as (Task & ProgressTask)[];
  const allTasks = everyTask.filter((t) => t.status !== "done");
  const onNow = allTasks.filter((t) => t.start_date <= today && t.end_date >= today);
  const starting = allTasks.filter((t) => t.start_date > today && t.start_date <= in3);
  const late = allTasks.filter((t) => t.end_date < today);

  // Things waiting on you, built from the jobs themselves.
  const needs: { text: string; href: string; tone?: "bad" }[] = [];
  const invs = (subInv.data ?? []) as R[];
  const toApprove = invs.filter((i) => i.status === "submitted");
  const toPay = invs.filter((i) => i.status === "approved");
  if (toApprove.length) needs.push({ text: `${toApprove.length} sub invoice${toApprove.length > 1 ? "s" : ""} to approve (${money(toApprove.reduce((s, i) => s + Number(i.amount), 0))})`, href: "/bills#approve" });
  if (toPay.length) needs.push({ text: `${toPay.length} approved invoice${toPay.length > 1 ? "s" : ""} to pay (${money(toPay.reduce((s, i) => s + Number(i.amount), 0))})`, href: "/bills#pay" });
  const clientsOn = await clientFeaturesOn();
  for (const s of clientsOn ? ((sels.data ?? []) as R[]) : []) {
    if (s.status === "chosen") needs.push({ text: `Approve the client's pick: ${s.item} (${jobName.get(s.project_id as string)})`, href: `/projects/${s.project_id}/selections` });
    else if (s.due_date && (s.due_date as string) <= in3) needs.push({ text: `Client still needs to pick ${s.item}, due ${date(s.due_date as string)} (${jobName.get(s.project_id as string)})`, href: `/projects/${s.project_id}/selections`, tone: (s.due_date as string) < today ? "bad" : undefined });
  }
  const bidCount = new Map<string, number>();
  for (const b of (bids.data ?? []) as R[]) bidCount.set(b.scope_id as string, (bidCount.get(b.scope_id as string) ?? 0) + 1);
  for (const s of (scopes.data ?? []) as R[]) {
    const n = bidCount.get(s.id as string) ?? 0;
    if (n && (!s.bid_due || (s.bid_due as string) <= today)) needs.push({ text: `${n} bid${n > 1 ? "s" : ""} in for ${s.title}. Pick one (${jobName.get(s.project_id as string)})`, href: `/projects/${s.project_id}/scopes/${s.id}` });
  }
  for (const c of (contracts.data ?? []) as R[]) {
    if (!c.sent_at) needs.push({ text: `Contract for ${subName.get(c.sub_id as string) ?? "a sub"} (${c.title}) not sent yet. Fill in scope and dates, then send (${jobName.get(c.project_id as string)})`, href: `/projects/${c.project_id}/contracts/${c.id}` });
  }
  const weekAgo = Date.now() - 7 * 86400000;
  for (const c of clientsOn ? ((cos.data ?? []) as R[]) : []) {
    if (c.sent_at && Date.parse(c.sent_at as string) < weekAgo) needs.push({ text: `Follow up: change order #${c.number} ${c.title} sent ${date(c.sent_at as string)}, not approved yet (${jobName.get(c.project_id as string)})`, href: `/projects/${c.project_id}/change-orders/${c.id}` });
  }
  for (const i of clientsOn ? ((cinv.data ?? []) as R[]) : []) {
    if (i.due_date && (i.due_date as string) < today) needs.push({ text: `Invoice #${i.number} was due ${date(i.due_date as string)} (${jobName.get(i.project_id as string)})`, href: `/projects/${i.project_id}/invoices/${i.id}`, tone: "bad" });
  }
  for (const d of (draws.data ?? []) as R[]) {
    if (d.submitted_at && Date.parse(d.submitted_at as string) < Date.now() - 10 * 86400000) needs.push({ text: `Draw ${d.number} sent ${date(d.submitted_at as string)}, not funded yet (${jobName.get(d.project_id as string)})`, href: `/projects/${d.project_id}/draws/${d.id}` });
  }
  const workingSubs = new Set(((contracts.data ?? []) as R[]).map((c) => c.sub_id as string));
  for (const s of (subs.data ?? []) as R[]) {
    if (!workingSubs.has(s.id as string)) continue;
    const exp = s.insurance_expires as string | null;
    if (exp && exp <= in30) needs.push({ text: `${s.name}: insurance ${exp < today ? "expired" : "expires"} ${date(exp)}`, href: `/subs/${s.id}`, tone: exp < today ? "bad" : undefined });
    else if (!exp) needs.push({ text: `${s.name}: no insurance certificate on file`, href: `/subs/${s.id}` });
    const wc = s.workers_comp_expires as string | null;
    if (!s.workers_comp_exempt && wc && wc <= in30) needs.push({ text: `${s.name}: workers comp ${wc < today ? "expired" : "expires"} ${date(wc)}`, href: `/subs/${s.id}`, tone: wc < today ? "bad" : undefined });
    if (!s.w9_received) needs.push({ text: `${s.name}: no W-9 on file`, href: `/subs/${s.id}` });
  }
  if (subsLate.length) needs.push({ text: `${subsLate.length} punch item${subsLate.length > 1 ? "s" : ""} past due with subs`, href: `/projects/${subsLate[0].project_id}/todos` });

  // Every job at a glance.
  const totalRows = (totals.data ?? []) as R[];
  const budgetBy = new Map(totalRows.map((r) => [r.project_id as string, Number(r.budgeted)]));
  const spentBy = new Map(totalRows.map((r) => [r.project_id as string, Number(r.spent)]));
  const lastLog = new Map(totalRows.filter((r) => r.last_log).map((r) => [r.project_id as string, r.last_log as string]));
  const tasksByJob = new Map<string, ProgressTask[]>();
  for (const t of everyTask) tasksByJob.set(t.project_id, [...(tasksByJob.get(t.project_id) ?? []), t]);
  const activeJobs = jobs.filter((j) => ACTIVE.includes(j.status));

  // Money at a glance: billed = costs recorded on the job (approved sub
  // invoices and imported bills); the total is the job budget, which already
  // holds awarded bids and approved change orders.
  const moneyOf = (id: string) => {
    const total = budgetBy.get(id) ?? 0;
    const billed = spentBy.get(id) ?? 0;
    return { total, billed, left: total - billed, pct: total ? Math.round((billed / total) * 100) : null };
  };
  const all = activeJobs.reduce((a, j) => { const m = moneyOf(j.id); return { total: a.total + m.total, billed: a.billed + m.billed }; }, { total: 0, billed: 0 });
  const allPct = all.total ? Math.round((all.billed / all.total) * 100) : null;

  // Jobs you can put an item on (plus whatever job an item is already on).
  const pickJobs = jobs.filter((j) => j.status !== "done" && j.status !== "lost");

  const row = (t: Todo) => (
    <li key={t.id} className="today-item">
      <form action={setDone}>
        <input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value="1" />
        <button className="tick" aria-label="Done" title="Done">✓</button>
      </form>
      <div className="grow">
        <div>{t.kind === "punch" && <span className="small muted">Punch: </span>}{t.title}</div>
        <div className="small muted">
          <JobPicker action={setJob} id={t.id} value={t.project_id} jobs={pickJobs} />
          {!t.project_id && (() => {
            const g = guessJob(t.title, pickJobs);
            return g && (
              <form action={setJob} className="job-guess">
                <input type="hidden" name="id" value={t.id} /><input type="hidden" name="project_id" value={g.id} />
                <button className="btn small">Put on {g.name}?</button>
              </form>
            );
          })()}
          {t.project_id && <Link href={`/projects/${t.project_id}/todos`} className="job-open" title="Open this job's list">↗</Link>}
          {t.location ? ` · ${t.location}` : ""}
          {dueBy(t)! < today && <span className="late"> · from {dayName(dueBy(t)!)} {date(dueBy(t)!)}</span>}
        </div>
      </div>
      <div className="row move">
        {(["tomorrow", "monday", "someday"] as const).map((w) => (
          <form key={w} action={moveItem}>
            <input type="hidden" name="id" value={t.id} /><input type="hidden" name="when" value={w} />
            <button className="btn small">{w === "tomorrow" ? "Tomorrow" : w === "monday" ? "Monday" : "Someday"}</button>
          </form>
        ))}
      </div>
    </li>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Today</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>{new Date(`${today}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })} · {me.full_name || me.email}</p>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      {activeJobs.length > 0 && (
        <section className="card money-bars">
          <div className="money-legend small muted">
            <span><i className="sw billed" />Billed</span><span><i className="sw left" />Left to complete</span><span><i className="sw over" />Over budget</span>
          </div>
          {activeJobs.map((j) => {
            const m = moneyOf(j.id);
            const over = m.left < 0;
            const w = m.pct === null ? 0 : Math.min(m.pct, 100);
            const inside = w >= 35;
            return (
              <div key={j.id} className="money-row">
                <Link href={`/projects/${j.id}/budget`} className="money-job">{j.name}</Link>
                {m.total ? (
                  <div className={`money-bar${over ? " over" : ""}`} title={`${money(m.billed)} billed of ${money(m.total)}`}>
                    <div className="billed" style={{ width: `${over ? 100 : w}%` }}>{over ? `${usd(m.billed)} billed · ${usd(-m.left)} over` : w >= 70 ? `${usd(m.billed)} billed · ${usd(m.left)} left` : inside && `${usd(m.billed)} billed`}</div>
                    {!over && <div className="left">{w >= 70 ? "" : inside ? `${usd(m.left)} left` : `${usd(m.billed)} billed · ${usd(m.left)} left`}</div>}
                  </div>
                ) : <div className="small muted">No budget yet · {usd(m.billed)} billed</div>}
                <strong className={`money-pct${over ? " late" : m.pct === null ? " muted" : ""}`}>{m.pct !== null ? `${m.pct}%` : "—"}</strong>
              </div>
            );
          })}
          <div className="money-total">
            <span>All jobs: {usd(all.billed)} billed of {usd(all.total)}</span>
            <span className={all.total - all.billed < 0 ? "late" : ""}>{all.total - all.billed < 0 ? `${usd(all.billed - all.total)} over` : `${usd(all.total - all.billed)} left`}{allPct !== null ? ` · ${allPct}%` : ""}</span>
          </div>
        </section>
      )}
      <form action={quickAdd} className="card stack quick-add">
        <textarea name="items" rows={2} placeholder={"Add to your list, one per line\nCall the inspector about framing"} aria-label="New items" />
        <div className="row">
          <select name="project_id" aria-label="Job" defaultValue="">
            <option value="">General (no job)</option>
            {jobs.filter((j) => j.status !== "done" && j.status !== "lost").map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
          <select name="when" aria-label="When" defaultValue="today">
            <option value="today">Today</option>
            <option value="tomorrow">Tomorrow</option>
            <option value="monday">Next Monday</option>
            <option value="someday">Someday</option>
          </select>
          <button className="btn primary">Add</button>
        </div>
      </form>

      <div className="grid-2">
        <section className="card">
          <div className="page-head" style={{ margin: 0 }}>
            <h2 style={{ margin: 0 }}>My list <span className="small muted">{list.length}</span></h2>
            <div className="row">
              {carried.length > 1 && <form action={carryAll}><button className="btn small">Move {carried.length} old items to today</button></form>}
              <Link href="/today/done" className="btn small">Done items</Link>
            </div>
          </div>
          {list.length === 0 ? <p className="muted">Nothing on your list. Add something above.</p> : <ul className="today-list">{list.map(row)}</ul>}
          {upcoming.length > 0 && (
            <details>
              <summary className="small">Coming up ({upcoming.length})</summary>
              <ul className="today-list">{upcoming.map(row)}</ul>
            </details>
          )}
          {someday.length > 0 && (
            <details>
              <summary className="small">Someday ({someday.length})</summary>
              <ul className="today-list">{someday.map((t) => (
                <li key={t.id} className="today-item">
                  <form action={setDone}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value="1" /><button className="tick" aria-label="Done">✓</button></form>
                  <div className="grow">{t.title}<div className="small muted">{t.project_id ? jobName.get(t.project_id) : "General"}</div></div>
                  <form action={moveItem} className="row move"><input type="hidden" name="id" value={t.id} /><input type="hidden" name="when" value="today" /><button className="btn small">Today</button></form>
                  <form action={deleteItem}><input type="hidden" name="id" value={t.id} /><button className="btn small danger" aria-label="Delete">×</button></form>
                </li>
              ))}</ul>
            </details>
          )}
          {doneToday.length > 0 && (
            <details>
              <summary className="small">Done today ({doneToday.length})</summary>
              <ul className="today-list">{doneToday.map((t) => (
                <li key={t.id} className="today-item done">
                  <form action={setDone}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value="0" /><button className="tick on" aria-label="Undo">✓</button></form>
                  <div className="grow">{t.title}</div>
                </li>
              ))}</ul>
            </details>
          )}
        </section>

        <section className="card">
          <h2 style={{ marginTop: 0 }}>Needs you <span className="small muted">{needs.length}</span></h2>
          {needs.length === 0 ? <p className="muted">Nothing waiting on you.</p> : (
            <ul className="needs">
              {needs.map((n, i) => <li key={i} className={n.tone === "bad" ? "bad" : ""}><Link href={n.href}>{n.text}</Link></li>)}
            </ul>
          )}
          <h3>On site</h3>
          {onNow.length + starting.length + late.length === 0 ? <p className="muted small">Nothing on the schedule for the next few days.</p> : (
            <ul className="needs">
              {late.map((t) => <li key={t.id} className="bad"><Link href={`/projects/${t.project_id}/schedule`}>Late: {t.name}, was due {date(t.end_date)} ({jobName.get(t.project_id)})</Link></li>)}
              {onNow.map((t) => <li key={t.id}><Link href={`/projects/${t.project_id}/schedule`}>Now: {t.name}{t.sub_id ? `, ${subName.get(t.sub_id)}` : ""} ({jobName.get(t.project_id)}), until {date(t.end_date)}</Link></li>)}
              {starting.map((t) => <li key={t.id}><Link href={`/projects/${t.project_id}/schedule`}>{dayName(t.start_date)}: {t.name} starts{t.sub_id ? `, ${subName.get(t.sub_id)}` : ""} ({jobName.get(t.project_id)})</Link></li>)}
            </ul>
          )}
        </section>
      </div>

      <h2>Every job</h2>
      <section className="card table-wrap">
        {activeJobs.length === 0 ? <p className="muted">No active jobs yet. Start one on <Link href="/projects/new">Jobs → New job</Link>.</p> : (
          <table>
            <thead>
              <tr><th>Job</th><th>Status</th><th>Schedule</th><th className="right">Open items</th><th>Last daily log</th></tr>
            </thead>
            <tbody>
              {activeJobs.map((j) => {
                const jt = allTasks.filter((t) => t.project_id === j.id);
                const progress = jobProgress(tasksByJob.get(j.id) ?? []);
                const lateN = jt.filter((t) => t.end_date < today).length;
                const next = jt.find((t) => t.end_date >= today);
                const items = open.filter((t) => t.project_id === j.id).length;
                const log = lastLog.get(j.id);
                const stale = j.status === "active" && (!log || log < todayLocal(-3));
                return (
                  <tr key={j.id}>
                    <td><Link href={`/projects/${j.id}`}>{j.name}</Link></td>
                    <td><span className={`badge ${j.status}`}>{PROJECT_STATUS_LABEL[j.status]}</span></td>
                    <td className="small">
                      {progress !== null ? <><strong>{progress}% complete</strong><div className="progress"><span style={{ width: `${progress}%` }} /></div></> : "No schedule"}
                      {lateN > 0 && <span className="late"> · {lateN} late</span>}
                      {next && <div className="muted">Next: {next.name}</div>}
                    </td>
                    <td className="right"><Link href={`/projects/${j.id}/todos`}>{items}</Link></td>
                    <td className={`small nowrap${stale ? " late" : ""}`}>{log ? date(log) : "None yet"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
