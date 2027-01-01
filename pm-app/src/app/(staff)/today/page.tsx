import Link from "next/link";
import { estCompletion, jobProgress, type ProgressTask } from "@/lib/schedule";
import { requireStaff } from "@/lib/auth";
import { OnNowStrip } from "@/components/OnNowStrip";
import { CompareWithQuickBooks } from "@/components/CompareWithQuickBooks";
import { JarvisTalk } from "@/components/JarvisTalk";
import { DailyLogButton, UnsavedLogs } from "@/components/VoiceLog";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";
import { date, localDate, money, PROJECT_STATUS_LABEL, todayLocal, type ProjectStatus } from "@/lib/format";
import { AddBox } from "@/components/AddBox";
import { Pop } from "@/components/Pop";
import { JobPicker } from "@/components/JobPicker";
import { waitTag } from "@/lib/email-track";
import { shortDue, sortWaiting, type WaitingItem } from "@/lib/waiting";
import { setWaitingDone } from "../waiting/actions";
import { GoodNightButton } from "@/components/MorningGreeting";
import { greetingFiles } from "@/lib/files";
import { guessJob } from "@/lib/guess-job";
import { orderWhy, type OrderFields } from "@/lib/order-ahead";
import { dueBy, jobsOnToday, lateTaskNeeds, myList, needsAttention } from "@/lib/today";
import { loadBudget } from "@/lib/budget";
import { barParts, isOver, type JobForecast } from "@/lib/forecast";
import { payBlockers } from "@/lib/pay-check";
import { waiverJobMissing } from "@/lib/waivers";
import { carryAll, deleteItem, moveItem, quickAdd, setDone, setJob } from "./actions";

export const metadata = { title: "Today" };

type Todo = OrderFields & { id: string; parent_id: string | null; project_id: string | null; kind: string; title: string; location: string | null; assigned_sub_id: string | null; due_date: string | null; planned_for: string | null; done_at: string | null; created_at: string };
type Task = { id: string; project_id: string; name: string; start_date: string; end_date: string; status: string; sub_id: string | null };
type R = Record<string, unknown>;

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
  const [projects, openTodos, doneTodos, tasks, subInv, sels, scopes, bids, cos, cinv, draws, subs, contracts, totals, waitQ, profiles, ownerReqs, extraAsks] = await Promise.all([
    supabase.from("projects").select("id, name, status, target_date, warranty_start, warranty_end, property_owner, address, legal_description").order("name"),
    supabase.from("todos").select("*").is("done_at", null).order("created_at"),
    supabase.from("todos").select("*").gte("done_at", since).order("created_at"),
    supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, status, sub_id, percent_complete").order("start_date"),
    supabase.from("sub_invoices").select("id, project_id, amount, status, waiver_status").in("status", ["submitted", "approved"]),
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
    supabase.from("waiting_items").select("*").is("done_at", null).order("created_at"),
    supabase.from("profiles").select("id, email, full_name").in("role", ["owner", "crew"]),
    supabase.from("owner_requests").select("project_id, kind, title").eq("status", "open").order("created_at"),
    supabase.from("sub_extra_requests").select("id, amount").eq("status", "open"),
  ]);
  const jobs = (projects.data ?? []) as { id: string; name: string; status: ProjectStatus; target_date: string | null; warranty_start: string | null; warranty_end: string | null }[];
  const jobName = new Map(jobs.map((j) => [j.id, j.name]));
  const subName = new Map(((subs.data ?? []) as R[]).map((s) => [s.id as string, s.name as string]));
  const open = (openTodos.data ?? []) as Todo[];
  const { list, carried, upcoming, someday } = myList(open, today);
  // "Waiting on" items share My list. One due within 3 days, late, or with nobody on it is up top.
  const waits = sortWaiting((waitQ.data ?? []) as WaitingItem[]);
  const waitNow = waits.filter((w) => !w.owner_id || (w.due_date && w.due_date <= in3));
  const waitLater = waits.filter((w) => !waitNow.includes(w) && w.due_date);
  const waitSomeday = waits.filter((w) => !waitNow.includes(w) && !w.due_date);
  const personName = new Map(((profiles.data ?? []) as { id: string; email: string; full_name: string | null }[]).map((p) => [p.id, p.full_name || p.email]));
  const openTitle = new Map(open.map((t) => [t.id, t.title]));
  const partOf = (t: Todo) => (t.parent_id && openTitle.has(t.parent_id) ? <div className="small muted">Part of: {openTitle.get(t.parent_id)}</div> : null);
  const doneToday = ((doneTodos.data ?? []) as Todo[]).filter((t) => t.done_at && localDate(t.done_at) === today);
  const subsLate = open.filter((t) => t.assigned_sub_id && t.due_date && t.due_date < today);

  const everyTask = (tasks.data ?? []) as (Task & ProgressTask)[];
  const allTasks = everyTask.filter((t) => t.status !== "done");
  // Something to order ahead: what it's for, linked to the schedule its date comes from.
  const orderNote = (t: Todo) => t.lead_weeks ? (
    <div className="small muted"><Link href={`/projects/${t.project_id}/schedule#order-ahead`}>{orderWhy(t, everyTask.find((k) => k.id === t.needed_for_task_id))}</Link></div>
  ) : null;
  const onNow = allTasks.filter((t) => t.start_date <= today && t.end_date >= today);
  const starting = allTasks.filter((t) => t.start_date > today && t.start_date <= in3);
  const late = allTasks.filter((t) => t.end_date < today);

  // Approved bills the pay checklist still holds back (waiver, paperwork, contract).
  const approvedIds = ((subInv.data ?? []) as R[]).filter((v) => v.status === "approved").map((v) => v.id as string);
  const blockers = approvedIds.length ? await payBlockers(supabase, approvedIds) : new Map<string, string[]>();
  const notReadyToPay = new Set([...blockers].filter(([, b]) => b.length > 0).map(([id]) => id));

  // Things waiting on you, built from the jobs themselves (src/lib/today.ts).
  // Jobs whose lien waivers can't be filled in yet.
  const waitingWaiver = new Set(((subInv.data ?? []) as R[]).filter((v) => v.waiver_status === "none").map((v) => v.project_id));
  const waiverDetails = ((projects.data ?? []) as unknown as { id: string; name: string; property_owner: string | null; address: string | null; legal_description: string | null }[]).filter((p) => waitingWaiver.has(p.id) && waiverJobMissing(p).length).map((p) => p.name);
  const needs = needsAttention({
    notReadyToPay, waiverDetails,
    today, in3, in30, jobName, subName, subsLate, warranties: jobs,
    clientsOn: await clientFeaturesOn(),
    subInvoices: subInv.data as R[] | null, extraAsks: extraAsks.data as R[] | null, selections: sels.data as R[] | null, scopes: scopes.data as R[] | null,
    bids: bids.data as R[] | null, contracts: contracts.data as R[] | null, changeOrders: cos.data as R[] | null,
    clientInvoices: cinv.data as R[] | null, ownerRequests: ownerReqs.data as R[] | null, draws: draws.data as R[] | null, subs: subs.data as R[] | null,
  });

  // Bills that don't match QuickBooks. Only on this page: what's read from QuickBooks never goes to the AI.
  const { count: offBooks } = me.role === "owner"
    ? await supabase.from("qbo_mismatches").select("key", { count: "exact", head: true }).eq("hidden", false)
    : { count: 0 };
  if (offBooks) needs.unshift({ text: `${offBooks} QuickBooks mismatch${offBooks === 1 ? "" : "es"} to fix`, href: "/bills#quickbooks", tone: "bad" });

  // Every job at a glance.
  const totalRows = (totals.data ?? []) as R[];
  const lastLog = new Map(totalRows.filter((r) => r.last_log).map((r) => [r.project_id as string, r.last_log as string]));
  const tasksByJob = new Map<string, ProgressTask[]>();
  for (const t of everyTask) tasksByJob.set(t.project_id, [...(tasksByJob.get(t.project_id) ?? []), t]);
  const moving = new Set([
    ...((contracts.data ?? []) as R[]).filter((c) => c.sent_at).map((c) => c.project_id as string),
    ...totalRows.filter((t) => Number(t.spent) > 0).map((t) => t.project_id as string),
  ]);
  const activeJobs = jobsOnToday(jobs, moving);
  // Jarvis's command deck readouts.
  const deck = {
    jobs: activeJobs.length,
    late: late.length,
    bills: ((subInv.data ?? []) as R[]).filter((v) => v.status === "submitted").length,
  };

  // Estimated completion per job: the schedule's finish, else the job's target
  // finish. Red when the schedule runs past the target. Nothing when neither.
  const estDone = (j: (typeof jobs)[number]) => {
    const e = estCompletion(tasksByJob.get(j.id) ?? [], j.target_date);
    if (!e) return null;
    const why = e.from === "schedule" ? "Last end date on the schedule" : "The job's target finish (no schedule dates yet)";
    return (
      <div className={`small est-done ${e.late ? "late" : "muted"}`} title={why}>
        Est. done {date(e.date)}{e.late && ` · target ${date(e.target)}`}
      </div>
    );
  };

  // Money at a glance, per active job: billed = costs recorded on the job
  // (approved sub invoices and imported bills); projected = billed + still to
  // come (src/lib/forecast.ts), against the job budget.
  const forecasts = await Promise.all(activeJobs.map((j) => loadBudget(supabase, j.id).then((b) => [j.id, b.forecast] as const)));
  const forecastBy = new Map<string, JobForecast>(forecasts);
  const all = [...forecastBy.values()].reduce(
    (a, f) => ({ budget: a.budget + f.budget, billed: a.billed + f.spent, projected: a.projected + f.projected }),
    { budget: 0, billed: 0, projected: 0 },
  );
  const noLog = (j: (typeof jobs)[number]) => { const log = lastLog.get(j.id); return j.status === "active" && (!log || log < todayLocal(-3)); };
  // Under each job's bar: where the schedule, to-dos and daily logs stand.
  const facts = (j: (typeof jobs)[number]) => {
    const jt = allTasks.filter((t) => t.project_id === j.id);
    const progress = jobProgress(tasksByJob.get(j.id) ?? []);
    const lateN = jt.filter((t) => t.end_date < today).length;
    const next = jt.find((t) => t.end_date >= today);
    const items = open.filter((t) => t.project_id === j.id).length;
    const log = lastLog.get(j.id);
    return (
      <div className="small money-facts">
        {j.status !== "active" && <span className={`badge ${j.status}`}>{PROJECT_STATUS_LABEL[j.status]}</span>}
        <Link href={`/projects/${j.id}/schedule`}>{progress === null ? "No schedule" : `${progress}% of schedule done`}</Link>
        {lateN > 0 && <Link className="late" href={`/projects/${j.id}/schedule`}>{lateN} late</Link>}
        {next && <span>Next: {next.name}</span>}
        <Link href={`/list?job=${j.id}`}>{items} to-do{items === 1 ? "" : "s"}</Link>
        <Link className={noLog(j) ? "late" : undefined} href={`/projects/${j.id}/logs`}>{log ? `Last daily log ${date(log)}` : "No daily log yet"}</Link>
      </div>
    );
  };
  const allDiff = all.budget - all.projected;
  needs.unshift(...lateTaskNeeds(late, jobName));
  for (const j of activeJobs) {
    const f = forecastBy.get(j.id);
    // Small overruns (under $500) show on the bar but don't nag in Needs you.
    if (f && isOver(f) && -f.variance >= 500) {
      needs.unshift({
        text: `${j.name} is projected ${usd(-f.variance)} over budget${f.overLines.length ? ` (${f.overLines.slice(0, 2).map((l) => l.label).join(", ")})` : ""}`,
        href: `/projects/${j.id}/budget`,
        tone: "bad",
      });
    }
  }

  // Owner only: the company name goes on contracts, lien waivers, invites and sub emails.
  const { data: company } = me.role === "owner" ? await supabase.from("company_settings").select("name").maybeSingle() : { data: null };
  // Owner only: the recorded good night voice for the Good night button, if uploaded in Settings.
  const night = me.role === "owner" ? (await greetingFiles(supabase)).greeting_night : null;
  const noCompanyName = me.role === "owner" && (!company?.name?.trim() || company.name.trim() === "Your Company");

  // Jobs you can put an item on (plus whatever job an item is already on).
  const pickJobs = jobs.filter((j) => j.status !== "done" && j.status !== "lost");

  const waitRow = (w: WaitingItem) => (
    <li key={w.id} className="today-item">
      <form action={setWaitingDone}>
        <input type="hidden" name="id" value={w.id} /><input type="hidden" name="done" value="1" /><input type="hidden" name="back" value="/today" />
        <button className="tick" aria-label="Done" title="Done">✓</button>
      </form>
      <div className="grow">
        <div><Link href={`/waiting/${w.id}`}>{w.title}</Link></div>
        <div className="small muted">
          <span className="wait-tag">{waitTag(w.email_state)}</span>
          {w.waiting_for ? `${w.waiting_for} · ` : ""}
          <span className={w.owner_id ? undefined : "late"}>{!w.owner_id ? "Nobody has it yet" : w.owner_id === me.id ? "You have it" : `${personName.get(w.owner_id) ?? "Someone"} has it`}</span>
          {" · "}<span className={w.due_date && w.due_date <= today ? "late" : undefined}>{shortDue(w.due_date, today)}</span>
          {w.project_id ? ` · ${jobName.get(w.project_id)}` : ""}
        </div>
      </div>
    </li>
  );

  const row = (t: Todo) => (
    <li key={t.id} className="today-item">
      <form action={setDone}>
        <input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value="1" />
        <button className="tick" aria-label="Done" title="Done">✓</button>
      </form>
      <div className="grow">
        <div>{t.kind === "punch" && <span className="small muted">Punch: </span>}{t.kind === "warranty" && <span className="small muted">Warranty: </span>}{t.title}{partOf(t)}{orderNote(t)}</div>
        <div className="small muted">
          {/* A subtask is always on its main task's job, an order on its schedule's, a warranty repair on its building's. */}
          {t.parent_id || t.lead_weeks || t.kind === "warranty" ? <span>{(t.project_id && jobName.get(t.project_id)) || "General"}</span> : <JobPicker action={setJob} id={t.id} value={t.project_id} jobs={pickJobs} />}
          {!t.project_id && !t.parent_id && (() => {
            const g = guessJob(t.title, pickJobs);
            return g && (
              <form action={setJob} className="job-guess">
                <input type="hidden" name="id" value={t.id} /><input type="hidden" name="project_id" value={g.id} />
                <button className="btn small">Put on {g.name}?</button>
              </form>
            );
          })()}
          {t.project_id && <Link href={`/projects/${t.project_id}/${t.kind === "warranty" ? "warranty" : "todos"}`} className="job-open" title="Open this job's list">↗</Link>}
          {t.location ? ` · ${t.location}` : ""}
          {dueBy(t)! < today && <span className="late"> · {t.lead_weeks && !t.planned_for ? "order by" : "from"} {dayName(dueBy(t)!)} {date(dueBy(t)!)}</span>}
        </div>
      </div>
      <Pop label={"Move \u25be"} className="move">
        {(["tomorrow", "monday", "someday"] as const).map((w) => (
          <form key={w} action={moveItem}>
            <input type="hidden" name="id" value={t.id} /><input type="hidden" name="when" value={w} />
            <button>{w === "tomorrow" ? "Tomorrow" : w === "monday" ? "Monday" : "Someday"}</button>
          </form>
        ))}
      </Pop>
    </li>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Today</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>{new Date(`${today}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })} · {me.full_name || me.email}</p>
        </div>
        {me.role === "owner" ? <GoodNightButton voiceUrl={night ? `/files/${night.id}` : null} /> : null}
      </div>
      {noCompanyName && (
        <p className="notice small">
          Add your company name in <Link href="/settings">Settings</Link>. Until then contracts say &ldquo;The Contractor&rdquo;,
          lien waivers can say &ldquo;Owner&rdquo;, and invites and sub emails leave the name out.
        </p>
      )}
      {error && <p className="error">{error}</p>}
      {me.role === "owner" ? <CompareWithQuickBooks /> : null}
      {me.role === "owner" ? <OnNowStrip myId={me.id} /> : null}
      {me.role === "owner" ? (
        <>
          <JarvisTalk ownerId={me.id} stats={deck}>
            <DailyLogButton jobs={activeJobs.filter((j) => j.status === "active" || j.status === "punch_list").map((j) => ({ id: j.id, name: j.name, logged: lastLog.get(j.id) === today }))} />
          </JarvisTalk>
          <UnsavedLogs ownerId={me.id} />
        </>
      ) : null}

      {activeJobs.length === 0 ? (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Jobs</h2>
          {jobs.length === 0 ? (
            <p className="muted">No jobs yet. Start one on <Link href="/projects/new">Jobs → New job</Link>.</p>
          ) : (
            <p className="muted">
              No job is being built yet. A job shows here once a contract goes out, money is spent on it, or its status on{" "}
              <Link href="/projects">Jobs</Link> is {PROJECT_STATUS_LABEL.signed}, {PROJECT_STATUS_LABEL.active} or {PROJECT_STATUS_LABEL.punch_list}.
            </p>
          )}
        </section>
      ) : (
        <section className="card money-bars">
          <h2 style={{ marginTop: 0 }}>Jobs</h2>
          <div className="money-legend small muted">
            <span><i className="sw billed" />Billed</span><span><i className="sw left" />Still to come</span><span><i className="sw over" />Over budget</span><span><i className="sw track" />Under budget</span>
          </div>
          {activeJobs.map((j) => {
            const f = forecastBy.get(j.id)!;
            const over = isOver(f);
            const parts = barParts(f.budget, f.spent, f.projected);
            const pct = f.budget ? Math.round((f.spent / f.budget) * 100) : null;
            // Each label sits on its own color. When a piece is too thin to hold
            // its label, the label goes just under the bar instead.
            const blackFits = parts.black >= 22;
            const goldFits = parts.gold >= 22;
            const redFits = parts.red >= 22;
            return (
              <div key={j.id} className="money-row">
                <div>
                  <Link href={`/projects/${j.id}/budget`} className="money-job">{j.name}</Link>
                  {estDone(j)}
                </div>
                {f.budget ? (
                  <div className="money-wrap">
                    <div className="money-bar" title={`${money(f.spent)} billed, ${money(f.toCome)} still to come, budget ${money(f.budget)}`}>
                      <div className="billed" style={{ width: `${parts.black}%` }}>{blackFits && `${usd(f.spent)} billed`}</div>
                      {parts.gold > 0 && <div className="left">{goldFits && `${usd(f.toCome)} to come`}</div>}
                      {parts.red > 0 && <div className="over-part" style={{ flex: `0 0 ${parts.red}%` }}>{redFits && `${usd(-f.variance)} over`}</div>}
                      {parts.under > 0 && <div className="under-part" style={{ flex: `0 0 ${parts.under}%` }} title={`${money(f.variance)} under budget`} />}
                    </div>
                    <div className="money-under small">
                      <span className={blackFits ? "fits" : ""}>{usd(f.spent)} billed</span>
                      <span className={`gold-text${goldFits ? " fits" : ""}`}>{usd(f.toCome)} to come</span>
                    </div>
                    <div className={`small money-proj ${over ? "late" : "muted"}`}>
                      <strong>Projected final {usd(f.projected)}</strong> · {over ? `${usd(-f.variance)} over` : f.variance >= 1 ? `${usd(f.variance)} under` : "on"} budget of {usd(f.budget)}
                    </div>
                    {facts(j)}
                  </div>
                ) : <div className="money-wrap"><div className="small muted">No budget yet · {usd(f.spent)} billed</div>{facts(j)}</div>}
                <strong className={`money-pct${over ? " late" : pct === null ? " muted" : ""}`} title="Billed so far, as % of budget">{pct !== null ? `${pct}%` : "—"}</strong>
              </div>
            );
          })}
          <div className="money-total">
            <span>All jobs: {usd(all.billed)} billed · projected final {usd(all.projected)} of {usd(all.budget)} budget</span>
            <span className={allDiff <= -1 ? "late" : ""}>{allDiff <= -1 ? `${usd(-allDiff)} over` : `${usd(allDiff)} under`}</span>
          </div>
        </section>
      )}
      <div className="grid-2">
        <section className="card">
          <div className="page-head" style={{ margin: 0 }}>
            <h2 style={{ margin: 0 }}>My list <span className="small muted">{list.length + waitNow.length}</span></h2>
            <div className="small today-links"><Link href="/list">Full list</Link><Link href="/today/done">Done items</Link></div>
          </div>
          <form action={quickAdd} className="quick-add today-add">
            <div className="today-add-line">
              <AddBox key={open.length} />
              <button className="btn primary">Add</button>
            </div>
            <details>
              <summary className="small">Pick a job or day</summary>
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
              </div>
            </details>
          </form>
          {carried.length > 1 && <form action={carryAll}><button className="btn small">Move {carried.length} old items to today</button></form>}
          {list.length + waitNow.length === 0 ? <p className="muted">Nothing on your list. Add something above.</p> : <ul className="today-list">{waitNow.map(waitRow)}{list.map(row)}</ul>}
          {upcoming.length + waitLater.length > 0 && (
            <details>
              <summary className="small">Coming up ({upcoming.length + waitLater.length})</summary>
              <ul className="today-list">{waitLater.map(waitRow)}{upcoming.map(row)}</ul>
            </details>
          )}
          {someday.length + waitSomeday.length > 0 && (
            <details>
              <summary className="small">Someday ({someday.length + waitSomeday.length})</summary>
              <ul className="today-list">{waitSomeday.map(waitRow)}{someday.map((t) => (
                <li key={t.id} className="today-item">
                  <form action={setDone}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="done" value="1" /><button className="tick" aria-label="Done">✓</button></form>
                  <div className="grow">{t.title}{partOf(t)}{orderNote(t)}<div className="small muted">{t.project_id ? jobName.get(t.project_id) : "General"}</div></div>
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
          {onNow.length + starting.length === 0 ? <p className="muted small">Nothing on the schedule for the next few days.</p> : (
            <ul className="needs small">
              {[...new Set(onNow.map((t) => t.project_id))].map((id) => (
                <li key={id}><Link href={`/projects/${id}/schedule`}>{jobName.get(id)}: {onNow.filter((t) => t.project_id === id).map((t) => `${t.name}${t.sub_id ? ` (${subName.get(t.sub_id)})` : ""} until ${date(t.end_date)}`).join(", ")}</Link></li>
              ))}
              {starting.map((t) => <li key={t.id}><Link href={`/projects/${t.project_id}/schedule`}>{dayName(t.start_date)}: {t.name} starts{t.sub_id ? `, ${subName.get(t.sub_id)}` : ""} ({jobName.get(t.project_id)})</Link></li>)}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
