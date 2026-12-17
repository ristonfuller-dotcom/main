// The read-only tools Claude can call. Every query runs as the person who
// connected (asUser), so row-level security decides what they can see, the
// same as in the app. Nothing here writes to the job data.
import "server-only";
import type { Transaction } from "@electric-sql/pglite";
import { asUser } from "@/lib/local/db";
import { todayLocal, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/format";
import { jobProgress, type ProgressTask } from "@/lib/schedule";
import { myList, needsAttention } from "@/lib/today";

export const MAX_ROWS = 200;

type R = Record<string, unknown>;
type Ctx = { userId: string; origin: string };
type Args = Record<string, unknown>;

export class ToolInputError extends Error {}

export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  run: (args: Args, ctx: Ctx) => Promise<unknown>;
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
                p.name as job, s.name as sub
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
    "One job in detail: its facts and money totals, schedule tasks that are late, happening now or starting soon, open to-dos and punch items, and the last few daily logs.",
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
      return {
        today,
        job: { ...job, status: PROJECT_STATUS_LABEL[job.status as ProjectStatus] ?? job.status, link: link(ctx, `/projects/${id}`) },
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

export const TOOLS: Tool[] = [getMyList, getNeedsAttention, listJobs, getJob, getSchedule, getScheduleChanges, getDailyLogs, search];
