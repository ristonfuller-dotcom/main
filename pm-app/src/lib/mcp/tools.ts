// The tools Claude can call. Every query runs as the person who connected
// (asUser), so row-level security decides what they can see and change, the
// same as in the app. The read tools change nothing. The list tools at the
// bottom (writes: true) only add, finish and move items on the shared list,
// and only for a connection that was allowed to (scope list:write).
import "server-only";
import type { Transaction } from "@electric-sql/pglite";
import { asUser } from "@/lib/local/db";
import { todayLocal, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/format";
import { jobProgress, type ProgressTask } from "@/lib/schedule";
import { myList, needsAttention } from "@/lib/today";
import { buildBudget } from "@/lib/budget";
import { benchByTrade, scorecards, tradeGroup, type ScorecardData, type Scorecard } from "@/lib/scorecard";

export const MAX_ROWS = 200;

type R = Record<string, unknown>;
type Ctx = { userId: string; origin: string; who?: string };
type Args = Record<string, unknown>;

export class ToolInputError extends Error {}

export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  run: (args: Args, ctx: Ctx) => Promise<unknown>;
  /** Changes data. Only runs for a connection allowed to change the list. */
  writes?: boolean;
};

// ---- small helpers ---------------------------------------------------------

const str = (a: Args, k: string, max = 200): string | undefined => {
  const v = a[k];
  if (v == null || v === "") return undefined;
  if (typeof v !== "string") throw new ToolInputError(`${k} must be text.`);
  return v.trim().slice(0, max);
};
const int = (a: Args, k: string, dflt: number, min: number, max: number): number => {
  const v = a[k];
  if (v == null || v === "") return dflt;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) throw new ToolInputError(`${k} must be a number.`);
  return Math.min(max, Math.max(min, Math.round(n)));
};
const isoDay = (a: Args, k: string): string | undefined => {
  const v = str(a, k, 10);
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ToolInputError(`${k} must be a date like 2026-12-31.`);
  return v;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rows<T = R>(tx: Transaction, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query<T>(sql, params)).rows;
}

const link = (ctx: Ctx, path: string) => `${ctx.origin}${path}`;

/** Find one job by its id, its number (12 or #12) or part of its name. */
async function findJob(tx: Transaction, job: string): Promise<R> {
  const j = job.trim();
  let found: R[] = [];
  if (UUID.test(j)) found = await rows(tx, "select id, number, name, status from public.projects where id = $1", [j]);
  else if (/^#?\d+$/.test(j)) found = await rows(tx, "select id, number, name, status from public.projects where number = $1", [Number(j.replace("#", ""))]);
  if (!found.length) {
    found = await rows(tx, "select id, number, name, status from public.projects where name ilike $1 or address ilike $1 order by (status in ('signed','active','punch_list')) desc, name limit 6", [`%${j.replace(/[%_]/g, "\\$&")}%`]);
  }
  if (!found.length) throw new ToolInputError(`No job matches "${j}". Use list_jobs to see them.`);
  if (found.length > 1) {
    const exact = found.filter((f) => String(f.name).toLowerCase() === j.toLowerCase());
    if (exact.length === 1) return exact[0];
    throw new ToolInputError(`"${j}" matches more than one job: ${found.map((f) => `#${f.number} ${f.name}`).join(", ")}. Say which.`);
  }
  return found[0];
}

const ACTIVE = ["signed", "active", "punch_list"];

// ---- the tools -------------------------------------------------------------

const getMyList: Tool = {
  name: "get_my_list",
  title: "My list",
  description:
    "The shared to-do list from the Today screen: what's planned for today or overdue (carried over), what's coming up, and what has no date. Also lists sub punch items that are past due.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: (_a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const today = todayLocal();
      const open = await rows<R & { title: string; planned_for: string | null; due_date: string | null; assigned_sub_id: string | null }>(
        tx,
        `select t.id, t.title, t.kind, t.location, t.notes, t.due_date, t.planned_for, t.assigned_sub_id, t.created_at,
                t.source, t.external_ref as ref, p.name as job, s.name as sub
           from public.todos t
           left join public.projects p on p.id = t.project_id
           left join public.subs s on s.id = t.assigned_sub_id
          where t.done_at is null
          order by t.created_at`,
      );
      const { list, carried, upcoming, someday } = myList(open, today);
      const strip = (t: R) => {
        const out = { ...t };
        delete out.assigned_sub_id;
        delete out.sub;
        return out;
      };
      return {
        today,
        today_and_overdue: list.map((t) => ({ ...strip(t), carried_over: carried.includes(t) })).slice(0, MAX_ROWS),
        coming_up: upcoming.map(strip).slice(0, MAX_ROWS),
        no_date: someday.map(strip).slice(0, MAX_ROWS),
        subs_past_due: open
          .filter((t) => t.assigned_sub_id && t.due_date && t.due_date < today)
          .map((t) => {
            const out: R = { ...t };
            delete out.assigned_sub_id;
            return out;
          })
          .slice(0, MAX_ROWS),
        link: link(ctx, "/today"),
      };
    }),
};

const getNeedsAttention: Tool = {
  name: "get_needs_attention",
  title: "Needs attention",
  description:
    "The 'Needs you' items from the Today screen: sub invoices to review, bids in, selections and contracts waiting, change orders and client invoices outstanding, draws submitted, expiring sub insurance, sub items past due. Also the open 'Waiting on' items (things an agency, bank or engineer needs from us), each with its owner, due date and whether it's late.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: (_a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const today = todayLocal();
      const q = (sql: string) => rows(tx, sql);
      const projects = await q("select id, name from public.projects");
      const subs = await q("select id, name, insurance_expires, workers_comp_expires, workers_comp_exempt, w9_received from public.subs");
      const settings = await q("select client_features from public.company_settings limit 1");
      const subsLate = await q(`select project_id from public.todos where done_at is null and assigned_sub_id is not null and due_date < '${today}'`);
      const needs = needsAttention({
        today,
        in3: todayLocal(3),
        in30: todayLocal(30),
        clientsOn: !!settings[0]?.client_features,
        jobName: new Map(projects.map((p) => [p.id as string, p.name as string])),
        subName: new Map(subs.map((s) => [s.id as string, s.name as string])),
        subsLate: subsLate as { project_id: string | null }[],
        subInvoices: await q("select id, amount, status from public.sub_invoices where status in ('submitted','approved')"),
        selections: await q("select id, project_id, item, status, due_date from public.selections where status <> 'approved'"),
        scopes: await q("select id, project_id, title, bid_due, status from public.scopes where status = 'bidding'"),
        bids: await q("select scope_id, status from public.sub_bids where status = 'submitted'"),
        contracts: await q("select id, sub_id, project_id, title, sent_at from public.subcontracts"),
        changeOrders: await q("select id, project_id, number, title, status, sent_at from public.change_orders where status = 'sent'"),
        clientInvoices: await q("select id, project_id, number, due_date, status from public.client_invoices where status = 'sent'"),
        draws: await q("select id, project_id, number, status, submitted_at from public.draws where status = 'submitted'"),
        subs,
      });
      const waiting = await rows(
        tx,
        `select w.id, w.title, w.waiting_for, w.contact, w.due_date::text as due_date, w.details, j.name as job,
                coalesce(nullif(p.full_name, ''), p.email) as owner
           from public.waiting_items w
           left join public.profiles p on p.id = w.owner_id
           left join public.projects j on j.id = w.project_id
          where w.done_at is null order by w.due_date nulls last limit ${MAX_ROWS}`,
      );
      return {
        today,
        items: needs.map((n) => ({ text: n.text, urgent: n.tone === "bad", link: link(ctx, n.href) })),
        waiting_on: waiting.map((w) => ({
          ...w,
          owner: w.owner ?? "nobody",
          late: !!w.due_date && (w.due_date as string) < today,
          link: link(ctx, `/waiting/${w.id}`),
        })),
      };
    }),
};

const listJobs: Tool = {
  name: "list_jobs",
  title: "List jobs",
  description:
    "Jobs (projects) with status, client, dates, contract price, budget and spent so far, schedule progress and last daily log. By default only jobs that are signed, active or in punch list.",
  inputSchema: {
    type: "object",
    properties: {
      status: {
        type: "string",
        enum: ["active", "all", "lead", "bidding", "signed", "punch_list", "done", "lost"],
        description: "active (default) = signed, active and punch list; all = every job.",
      },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const status = str(a, "status") ?? "active";
      if (!["active", "all", "lead", "bidding", "signed", "punch_list", "done", "lost"].includes(status)) {
        throw new ToolInputError("status must be active, all, lead, bidding, signed, punch_list, done or lost.");
      }
      const where = status === "all" ? "" : status === "active" ? `where p.status in ('signed','active','punch_list')` : `where p.status = $1`;
      const params = status === "all" || status === "active" ? [] : [status];
      const jobs = await rows(
        tx,
        `select p.id, p.number, p.name, p.status, p.address, c.name as client, p.contract_type, p.start_date, p.target_date,
                p.contract_price, t.budgeted, t.spent, t.last_log
           from public.projects p
           left join public.clients c on c.id = p.client_id
           left join public.project_totals t on t.project_id = p.id
           ${where}
          order by p.number desc
          limit ${MAX_ROWS}`,
        params,
      );
      const tasks = await rows<ProgressTask & { project_id: string }>(
        tx,
        "select project_id, start_date, end_date, percent_complete, status, planned_days from public.schedule_tasks",
      );
      const byJob = new Map<string, ProgressTask[]>();
      for (const t of tasks) byJob.set(t.project_id, [...(byJob.get(t.project_id) ?? []), t]);
      return {
        count: jobs.length,
        jobs: jobs.map((j) => ({
          ...j,
          status: PROJECT_STATUS_LABEL[j.status as ProjectStatus] ?? j.status,
          schedule_percent_done: jobProgress(byJob.get(j.id as string) ?? []),
          link: link(ctx, `/projects/${j.id}`),
        })),
      };
    }),
};

const getJob: Tool = {
  name: "get_job",
  title: "Job details",
  description:
    "One job in detail: its facts and money totals (with projected final cost: spent + left on sub contracts + budget for trades not awarded yet), schedule tasks that are late, happening now or starting soon, open to-dos and punch items, and the last few daily logs.",
  inputSchema: {
    type: "object",
    properties: { job: { type: "string", description: "Job number (12 or #12), id, or part of its name or address." } },
    required: ["job"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const ref = str(a, "job");
      if (!ref) throw new ToolInputError("Say which job.");
      const { id } = await findJob(tx, ref);
      const today = todayLocal();
      const [job] = await rows(
        tx,
        `select p.id, p.number, p.name, p.status, p.address, c.name as client, p.contract_type, p.start_date, p.target_date,
                p.contract_price, p.notes, t.budgeted, t.spent, t.last_log
           from public.projects p
           left join public.clients c on c.id = p.client_id
           left join public.project_totals t on t.project_id = p.id
          where p.id = $1`,
        [id],
      );
      const tasks = await rows<R & ProgressTask>(
        tx,
        `select st.id, st.name, st.start_date, st.end_date, st.status, st.percent_complete, st.waiting_on, st.planned_days, s.name as sub
           from public.schedule_tasks st left join public.subs s on s.id = st.sub_id
          where st.project_id = $1 order by st.start_date nulls last, st.sort`,
        [id],
      );
      const open = tasks.filter((t) => t.status !== "done");
      const in7 = todayLocal(7);
      const todos = await rows(
        tx,
        `select t.id, t.kind, t.title, t.location, t.due_date, t.planned_for, s.name as sub
           from public.todos t left join public.subs s on s.id = t.assigned_sub_id
          where t.project_id = $1 and t.done_at is null order by t.due_date nulls last, t.created_at limit ${MAX_ROWS}`,
        [id],
      );
      const logs = await rows(
        tx,
        "select log_date, weather, temp_f, crew_count, work_done, issues from public.daily_logs where project_id = $1 order by log_date desc limit 5",
        [id],
      );
      // Projected final cost, the same math as the app's Budget page.
      const budget = buildBudget({
        lines: await rows(tx, "select id, name, category, sort, budgeted_cost, committed_cost, source, finished from public.budget_lines where project_id = $1 order by sort, created_at", [id]),
        costs: await rows(tx, "select budget_line_id, category, amount from public.cost_entries where project_id = $1", [id]),
        drawLines: await rows(
          tx,
          "select dl.budget_line_id, dl.amount from public.draw_lines dl join public.draws d on d.id = dl.draw_id where d.project_id = $1 and d.status in ('submitted', 'funded')",
          [id],
        ),
        contracts: await rows(tx, "select id, budget_line_id, amount from public.subcontracts where project_id = $1", [id]),
        billedInvoices: await rows(tx, "select subcontract_id, amount from public.sub_invoices where project_id = $1 and status in ('approved', 'paid')", [id]),
        jobDone: job.status === "done",
      });
      const f = budget.forecast;
      return {
        today,
        job: { ...job, status: PROJECT_STATUS_LABEL[job.status as ProjectStatus] ?? job.status, link: link(ctx, `/projects/${id}`) },
        projected_final_cost: {
          projected: f.projected,
          budget: f.budget,
          spent: f.spent,
          still_to_come: f.toCome,
          over_budget_by: f.variance < 0 ? -f.variance : 0,
          under_budget_by: f.variance > 0 ? f.variance : 0,
          spent_with_no_budget_line: f.unbudgeted,
          lines_running_over: f.overLines.slice(0, 10),
          how: "Spent + what's left on sub contracts + full budget for trades not awarded yet. Lines marked finished count only what's spent.",
        },
        schedule: {
          percent_done: jobProgress(tasks),
          late: open.filter((t) => t.end_date && t.end_date < today),
          now: open.filter((t) => t.start_date && t.end_date && t.start_date <= today && t.end_date >= today),
          next_7_days: open.filter((t) => t.start_date && t.start_date > today && t.start_date <= in7),
          undated: open.filter((t) => !t.start_date || !t.end_date).length,
          total_tasks: tasks.length,
        },
        open_items: todos,
        recent_logs: logs,
      };
    }),
};

const getSchedule: Tool = {
  name: "get_schedule",
  title: "Schedule",
  description:
    "Schedule tasks with start and end dates, status, % done, the sub doing it and what it waits on. Filter by job and by a date range (tasks that overlap the range). Leave job out for every job.",
  inputSchema: {
    type: "object",
    properties: {
      job: { type: "string", description: "Job number, id, or part of its name. Optional." },
      from: { type: "string", description: "First day, YYYY-MM-DD. Optional." },
      to: { type: "string", description: "Last day, YYYY-MM-DD. Optional." },
      include_done: { type: "boolean", description: "Include finished tasks. Default false." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const ref = str(a, "job");
      const from = isoDay(a, "from");
      const to = isoDay(a, "to");
      const where: string[] = [];
      const params: unknown[] = [];
      if (ref) {
        params.push((await findJob(tx, ref)).id);
        where.push(`st.project_id = $${params.length}`);
      } else where.push(`p.status in (${ACTIVE.map((s) => `'${s}'`).join(",")})`);
      if (a.include_done !== true) where.push("st.status <> 'done'");
      if (from) {
        params.push(from);
        where.push(`(st.end_date is null or st.end_date >= $${params.length})`);
      }
      if (to) {
        params.push(to);
        where.push(`(st.start_date is null or st.start_date <= $${params.length})`);
      }
      const tasks = await rows(
        tx,
        `select p.name as job, st.id, st.name, st.start_date, st.end_date, st.status, st.percent_complete, st.waiting_on,
                st.planned_days, s.name as sub, st.notes
           from public.schedule_tasks st
           join public.projects p on p.id = st.project_id
           left join public.subs s on s.id = st.sub_id
          where ${where.join(" and ")}
          order by st.start_date nulls last, p.name, st.sort
          limit ${MAX_ROWS + 1}`,
        params,
      );
      return { today: todayLocal(), count: Math.min(tasks.length, MAX_ROWS), more: tasks.length > MAX_ROWS, tasks: tasks.slice(0, MAX_ROWS) };
    }),
};

const getScheduleChanges: Tool = {
  name: "get_schedule_changes",
  title: "Schedule changes",
  description: "The history of schedule date moves (who moved what, from when to when, and why), newest first.",
  inputSchema: {
    type: "object",
    properties: {
      job: { type: "string", description: "Job number, id, or part of its name. Optional." },
      days: { type: "number", description: "How many days back. Default 14, at most 365." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const ref = str(a, "job");
      const days = int(a, "days", 14, 1, 365);
      const params: unknown[] = [days];
      let jobWhere = "";
      if (ref) {
        params.push((await findJob(tx, ref)).id);
        jobWhere = "and c.project_id = $2";
      }
      const changes = await rows(
        tx,
        `select p.name as job, c.task_name, c.changed_at, c.changed_by_name, c.old_start, c.old_end, c.new_start, c.new_end, c.reason
           from public.schedule_task_changes c join public.projects p on p.id = c.project_id
          where c.changed_at >= now() - make_interval(days => $1) ${jobWhere}
          order by c.changed_at desc limit ${MAX_ROWS}`,
        params,
      );
      return { days, count: changes.length, changes };
    }),
};

const getDailyLogs: Tool = {
  name: "get_daily_logs",
  title: "Daily logs",
  description: "Daily logs (weather, crew count, work done, issues), newest first. Filter by job and dates.",
  inputSchema: {
    type: "object",
    properties: {
      job: { type: "string", description: "Job number, id, or part of its name. Optional." },
      from: { type: "string", description: "First day, YYYY-MM-DD. Optional." },
      to: { type: "string", description: "Last day, YYYY-MM-DD. Optional." },
      limit: { type: "number", description: "Most logs to return. Default 20, at most 200." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const ref = str(a, "job");
      const from = isoDay(a, "from");
      const to = isoDay(a, "to");
      const limit = int(a, "limit", 20, 1, MAX_ROWS);
      const where: string[] = ["true"];
      const params: unknown[] = [];
      if (ref) {
        params.push((await findJob(tx, ref)).id);
        where.push(`l.project_id = $${params.length}`);
      }
      if (from) {
        params.push(from);
        where.push(`l.log_date >= $${params.length}`);
      }
      if (to) {
        params.push(to);
        where.push(`l.log_date <= $${params.length}`);
      }
      const logs = await rows(
        tx,
        `select p.name as job, l.log_date, l.weather, l.temp_f, l.crew_count, l.work_done, l.issues
           from public.daily_logs l join public.projects p on p.id = l.project_id
          where ${where.join(" and ")}
          order by l.log_date desc, p.name limit ${limit}`,
        params,
      );
      return { count: logs.length, logs };
    }),
};

const search: Tool = {
  name: "search",
  title: "Search",
  description: "Search jobs, to-dos and punch items, schedule tasks, daily logs, subs and Waiting on items for some words.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", description: "Words to look for." } },
    required: ["query"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const query = str(a, "query", 100);
      if (!query || query.length < 2) throw new ToolInputError("Search for at least 2 characters.");
      const like = `%${query.replace(/[%_\\]/g, "\\$&")}%`;
      const n = 25;
      const waiting = await rows(tx, `select w.id, w.title, w.waiting_for, w.due_date::text as due_date, w.done_at, j.name as job, coalesce(nullif(p.full_name, ''), p.email) as owner from public.waiting_items w left join public.projects j on j.id = w.project_id left join public.profiles p on p.id = w.owner_id where w.title ilike $1 or w.details ilike $1 or w.waiting_for ilike $1 or w.contact ilike $1 order by w.done_at nulls first, w.due_date limit ${n}`, [like]);
      const [jobs, items, tasks, logs, subs] = [
        await rows(tx, `select id, number, name, status, address from public.projects where name ilike $1 or address ilike $1 or notes ilike $1 order by number desc limit ${n}`, [like]),
        await rows(tx, `select t.id, t.kind, t.title, t.location, t.due_date, t.done_at, p.name as job from public.todos t left join public.projects p on p.id = t.project_id where t.title ilike $1 or t.notes ilike $1 or t.location ilike $1 order by t.done_at nulls first, t.created_at desc limit ${n}`, [like]),
        await rows(tx, `select st.id, st.name, st.start_date, st.end_date, st.status, p.name as job from public.schedule_tasks st join public.projects p on p.id = st.project_id where st.name ilike $1 or st.notes ilike $1 or st.waiting_on ilike $1 order by st.start_date desc nulls last limit ${n}`, [like]),
        await rows(tx, `select l.log_date, p.name as job, l.work_done, l.issues from public.daily_logs l join public.projects p on p.id = l.project_id where l.work_done ilike $1 or l.issues ilike $1 order by l.log_date desc limit ${n}`, [like]),
        await rows(tx, `select id, name, trade, contact_name from public.subs where name ilike $1 or trade ilike $1 or contact_name ilike $1 order by name limit ${n}`, [like]),
      ];
      return {
        query,
        jobs: jobs.map((j) => ({ ...j, link: link(ctx, `/projects/${j.id}`) })),
        list_items: items,
        schedule_tasks: tasks,
        daily_logs: logs,
        subs,
        waiting_on: waiting.map((w) => ({ ...w, link: link(ctx, `/waiting/${w.id}`) })),
      };
    }),
};

const ISO = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

function shapeCard(ctx: Ctx, s: Scorecard) {
  const r = (f: number | null) => (f == null ? null : Math.round(f * 1000) / 10);
  return {
    sub: s.sub.name,
    trade: s.trade,
    grade: s.grade,
    score: s.score,
    parts: s.parts.map((p) => ({ part: p.label, score: p.score, why: p.why })),
    invited: s.invited,
    bids_sent: s.bids,
    said_no: s.saidNo,
    never_answered: s.ghosted,
    bid_rate_pct: r(s.bidRate),
    median_days_to_bid: s.daysToBid,
    won: s.wins,
    win_rate_pct: r(s.winRate),
    low_bid_count: s.lowest,
    packages_with_other_bids: s.compared,
    avg_pct_above_low_bid: r(s.vsLow),
    contracts: s.contracts.length,
    bid_total: s.bidTotal,
    contract_total_now: s.currentTotal,
    change_orders: s.changeOrders,
    change_order_total: s.changeOrderTotal,
    final_vs_bid_pct: r(s.growth),
    billed_over_contract: s.billedOver,
    tasks_finished: s.finishedTasks,
    tasks_on_time: s.onTime,
    avg_days_late: s.avgDaysLate == null ? null : Math.round(s.avgDaysLate * 10) / 10,
    tasks_late_now: s.lateNow,
    paperwork: s.paperwork,
    paperwork_issues: s.paperworkIssues,
    link: link(ctx, `/subs/${s.sub.id}`),
  };
}

const getSubScorecard: Tool = {
  name: "get_sub_scorecard",
  title: "Sub scorecard",
  description:
    "How subs have done for us, ranked by trade: grade (A-F) and score, bid rate, days to bid, win rate, how far above the low bid, final cost vs bid with change orders, on-time finishes from the schedule, and paperwork. Give a sub's name for one sub, a trade for that trade's ranked list, or nothing for every trade.",
  inputSchema: {
    type: "object",
    properties: {
      sub: { type: "string", description: "Part of a sub's name. Optional." },
      trade: { type: "string", description: "A trade, like Plumbing. Optional." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const subQ = str(a, "sub", 100)?.toLowerCase();
      const tradeQ = str(a, "trade", 100);
      const data: ScorecardData = {
        subs: await rows(tx, "select id, name, trade, insurance_expires::text as insurance_expires, workers_comp_expires::text as workers_comp_expires, workers_comp_exempt, w9_received from public.subs"),
        scopes: await rows(tx, "select id, project_id, title, trade, status::text as status, bid_due::text as bid_due from public.scopes"),
        invites: await rows(tx, `select scope_id, sub_id, ${ISO("sent_at")} as sent_at, ${ISO("viewed_at")} as viewed_at, response from public.scope_invites`),
        bids: await rows(tx, `select id, scope_id, sub_id, amount::float8 as amount, status::text as status, ${ISO("submitted_at")} as submitted_at from public.sub_bids`),
        contracts: await rows(tx, "select id, sub_id, scope_id, project_id, title, amount::float8 as amount from public.subcontracts"),
        changeOrders: await rows(tx, "select subcontract_id, sub_change::float8 as sub_change, status::text as status from public.change_orders"),
        invoices: await rows(tx, "select subcontract_id, sub_id, amount::float8 as amount, status::text as status, is_retainage_release from public.sub_invoices"),
        tasks: await rows(tx, "select sub_id, project_id, name, start_date::text as start_date, end_date::text as end_date, baseline_end::text as baseline_end, actual_finish::text as actual_finish, status::text as status from public.schedule_tasks where sub_id is not null"),
      };
      const all = scorecards(data, todayLocal(), todayLocal(30));
      if (subQ) {
        const found = all.filter((s) => s.sub.name.toLowerCase().includes(subQ));
        if (!found.length) throw new ToolInputError(`No sub matches "${subQ}".`);
        return { today: todayLocal(), subs: found.slice(0, 20).map((s) => shapeCard(ctx, s)) };
      }
      const { trades, noSubs } = benchByTrade(all);
      const want = tradeQ ? tradeGroup(tradeQ) : null;
      const shown = want ? trades.filter((t) => t.trade.toLowerCase() === want.toLowerCase()) : trades;
      if (want && !shown.length) throw new ToolInputError(`No subs in "${tradeQ}". Trades with subs: ${trades.map((t) => t.trade).join(", ")}.`);
      return {
        today: todayLocal(),
        how_graded: "Shows up 20%, Price 20%, Holds price 25%, On time 25%, Paperwork 10%. Only parts with history count; needs two besides paperwork for a grade.",
        trades: shown.map((t) => ({ trade: t.trade, warning: t.warning, ranked: t.subs.map((s) => shapeCard(ctx, s)) })),
        trades_with_no_subs: want ? undefined : noSubs,
        link: link(ctx, want ? `/subs/scorecard?trade=${encodeURIComponent(shown[0].trade)}` : "/subs/scorecard"),
      };
    }),
};

// ---- list tools (change data) ----------------------------------------------

const REF_MAX = 300;

/** A date, or "none" to clear it. undefined = not given. */
const dayOrNone = (a: Args, k: string): string | null | undefined => {
  const v = str(a, k, 10);
  if (v === undefined) return undefined;
  if (v.toLowerCase() === "none") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ToolInputError(`${k} must be a date like 2026-12-31, or "none".`);
  return v;
};

/** A job, or "general" for no job. undefined = not given. */
async function jobOrGeneral(tx: Transaction, a: Args): Promise<string | null | undefined> {
  const j = str(a, "job");
  if (j === undefined) return undefined;
  if (["general", "none", "no job"].includes(j.toLowerCase())) return null;
  return (await findJob(tx, j)).id as string;
}

const ITEM_SQL = `select t.id, t.title, t.kind, t.notes, t.due_date::text as due_date, t.planned_for::text as planned_for,
       t.done_at, t.done_by_name, t.source, t.external_ref as ref, t.assigned_sub_id, t.updated_at, p.name as job, t.project_id
  from public.todos t left join public.projects p on p.id = t.project_id`;

function shapeItem(ctx: Ctx, t: R) {
  return {
    id: t.id,
    title: t.title,
    job: t.job ?? "General",
    due_date: t.due_date ?? null,
    planned_for: t.planned_for ?? null,
    notes: t.notes ?? null,
    done: !!t.done_at,
    done_at: t.done_at ?? null,
    done_by: t.done_by_name ?? null,
    source: t.source ?? null,
    ref: t.ref ?? null,
    updated_at: t.updated_at,
    link: link(ctx, t.project_id ? `/projects/${t.project_id}/todos` : "/today"),
  };
}

/** One list item by its id or its ref. Sub items are the sub's, not ours to change. */
async function findItem(tx: Transaction, a: Args): Promise<R> {
  const id = str(a, "id", 40);
  const ref = str(a, "ref", REF_MAX);
  if (!id && !ref) throw new ToolInputError("Give the item's id or its ref.");
  if (id && !UUID.test(id)) throw new ToolInputError("id must be an item id from get_my_list.");
  const found = id
    ? await rows(tx, `${ITEM_SQL} where t.id = $1`, [id])
    : await rows(tx, `${ITEM_SQL} where t.external_ref = $1`, [ref]);
  if (!found.length) throw new ToolInputError(id ? "No list item has that id." : "No list item is linked to that ref.");
  if (found[0].assigned_sub_id) throw new ToolInputError("That item is assigned to a sub, so only they or the office can change it.");
  return found[0];
}

const itemArgs = {
  id: { type: "string", description: "The item's id (from get_my_list or add_to_my_list)." },
  ref: { type: "string", description: "Or the link of the task in Claude that the item is tied to." },
};

const addToMyList: Tool = {
  name: "add_to_my_list",
  title: "Add to my list",
  writes: true,
  description:
    "Add one item to the shared list on the Today screen (everyone on staff sees it), on a job or as General. Give ref (the task's link in Claude) so it is never added twice: if an item already has that ref, or an open item on the same job has the same title, that item is returned instead of a new one.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "What needs doing, in plain words." },
      job: { type: "string", description: 'Job number, name or address. Leave out or say "general" for no job.' },
      due_date: { type: "string", description: "Due date, YYYY-MM-DD (Alaska time). Optional." },
      planned_for: { type: "string", description: "Day to put it on, YYYY-MM-DD. Optional; without either date it sits under No date." },
      notes: { type: "string", description: "Optional notes." },
      ref: { type: "string", description: "The task's link in Claude, so the two stay tied together." },
    },
    required: ["title"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const title = str(a, "title", 500);
      if (!title) throw new ToolInputError("title is needed.");
      const ref = str(a, "ref", REF_MAX);
      const due = isoDay(a, "due_date") ?? null;
      const planned = isoDay(a, "planned_for") ?? null;
      const notes = str(a, "notes", 2000) ?? null;
      const projectId = (await jobOrGeneral(tx, a)) ?? null;

      if (ref) {
        const linked = await rows(tx, `${ITEM_SQL} where t.external_ref = $1`, [ref]);
        if (linked.length) return { status: "already_linked", item: shapeItem(ctx, linked[0]) };
      }
      const same = await rows(
        tx,
        `${ITEM_SQL} where t.done_at is null and t.assigned_sub_id is null and lower(t.title) = lower($1)
           and t.project_id is not distinct from $2 order by t.created_at limit 1`,
        [title, projectId],
      );
      if (same.length) {
        if (ref && !same[0].ref) {
          await tx.query("update public.todos set external_ref = $1, source = coalesce(source, 'claude') where id = $2", [ref, same[0].id]);
          const [item] = await rows(tx, `${ITEM_SQL} where t.id = $1`, [same[0].id]);
          return { status: "linked_existing", item: shapeItem(ctx, item) };
        }
        return { status: "already_on_list", item: shapeItem(ctx, same[0]) };
      }
      const [made] = await rows<{ id: string }>(
        tx,
        `insert into public.todos (title, project_id, kind, due_date, planned_for, notes, source, external_ref)
         values ($1, $2, 'todo', $3, $4, $5, 'claude', $6) returning id`,
        [title, projectId, due, planned, notes, ref ?? null],
      );
      const [item] = await rows(tx, `${ITEM_SQL} where t.id = $1`, [made.id]);
      return { status: "added", item: shapeItem(ctx, item) };
    }),
};

const setItemDone: Tool = {
  name: "set_item_done",
  title: "Mark list item done",
  writes: true,
  description: "Mark one list item done, or not done again (done: false). Find it by id or by ref.",
  inputSchema: {
    type: "object",
    properties: { ...itemArgs, done: { type: "boolean", description: "true = done (default), false = not done." } },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      if (a.done != null && typeof a.done !== "boolean") throw new ToolInputError("done must be true or false.");
      const done = a.done !== false;
      const item = await findItem(tx, a);
      if (!!item.done_at === done) return { status: "unchanged", item: shapeItem(ctx, item) };
      const by = `${ctx.who || "Someone"} (via Claude)`.slice(0, 120);
      await tx.query(
        "update public.todos set done_at = case when $1 then now() else null end, done_by_name = case when $1 then $2 else null end where id = $3",
        [done, by, item.id],
      );
      const [after] = await rows(tx, `${ITEM_SQL} where t.id = $1`, [item.id]);
      return { status: done ? "done" : "reopened", item: shapeItem(ctx, after) };
    }),
};

const moveListItem: Tool = {
  name: "move_list_item",
  title: "Move list item",
  writes: true,
  description:
    'Change one list item\'s day, due date or job. Find it by id or by ref. Only what you give changes; "none" clears a date and job "general" takes it off a job.',
  inputSchema: {
    type: "object",
    properties: {
      ...itemArgs,
      planned_for: { type: "string", description: 'Day to put it on, YYYY-MM-DD, or "none".' },
      due_date: { type: "string", description: 'Due date, YYYY-MM-DD, or "none".' },
      job: { type: "string", description: 'Job number, name or address, or "general".' },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const item = await findItem(tx, a);
      const planned = dayOrNone(a, "planned_for");
      const due = dayOrNone(a, "due_date");
      const job = await jobOrGeneral(tx, a);
      if (planned === undefined && due === undefined && job === undefined) throw new ToolInputError("Give planned_for, due_date or job to change.");
      await tx.query(
        `update public.todos set
           planned_for = case when $1 then $2::date else planned_for end,
           due_date = case when $3 then $4::date else due_date end,
           project_id = case when $5 then $6::uuid else project_id end
         where id = $7`,
        [planned !== undefined, planned ?? null, due !== undefined, due ?? null, job !== undefined, job ?? null, item.id],
      );
      const [after] = await rows(tx, `${ITEM_SQL} where t.id = $1`, [item.id]);
      return { status: "moved", item: shapeItem(ctx, after) };
    }),
};

const findListItems: Tool = {
  name: "find_list_items",
  title: "Find list items by ref",
  description: "Look up list items, done or not, by the links of their tasks in Claude. Returns the ones found and the refs with no item.",
  inputSchema: {
    type: "object",
    properties: { refs: { type: "array", items: { type: "string" }, description: "Up to 100 task links." } },
    required: ["refs"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const raw = a.refs;
      if (!Array.isArray(raw) || raw.some((r) => typeof r !== "string")) throw new ToolInputError("refs must be a list of text.");
      const refs = [...new Set((raw as string[]).map((r) => r.trim().slice(0, REF_MAX)).filter(Boolean))].slice(0, 100);
      if (!refs.length) throw new ToolInputError("Give at least one ref.");
      const found = await rows(tx, `${ITEM_SQL} where t.external_ref = any($1::text[])`, [refs]);
      const have = new Set(found.map((f) => f.ref as string));
      return { items: found.map((f) => shapeItem(ctx, f)), not_found: refs.filter((r) => !have.has(r)) };
    }),
};

export const TOOLS: Tool[] = [
  getMyList, getNeedsAttention, listJobs, getJob, getSchedule, getScheduleChanges, getDailyLogs, search, getSubScorecard,
  findListItems, addToMyList, setItemDone, moveListItem,
];
