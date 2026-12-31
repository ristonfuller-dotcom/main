// The tools Claude can call. Every query runs as the person who connected
// (asUser), so row-level security decides what they can see and change, the
// same as in the app. The read tools change nothing. The list tools at the
// bottom (writes: true) only add, finish and move items on the shared list and
// the emails tracked on it, and only for a connection that was allowed to (scope list:write).
import "server-only";
import type { Transaction } from "@electric-sql/pglite";
import { asUser } from "@/lib/local/db";
import { todayLocal, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/format";
import { jobProgress, type ProgressTask } from "@/lib/schedule";
import { myList, needsAttention, type NeedsInput } from "@/lib/today";
import { answerState, type AnswerTask, type DateAnswer } from "@/lib/task-answers";
import { EMAIL_TAG, type EmailState } from "@/lib/email-track";
import { cleanLink } from "@/lib/waiting";
import { buildBudget } from "@/lib/budget";
import { benchByTrade, scorecards, tradeGroup, type ScorecardData, type Scorecard } from "@/lib/scorecard";
import { mixesKinds, pricingGroup } from "@/lib/cost-history";
import { COST_TYPE_NAMES, TYPE_LABEL, defaultType, parseCostTypes, rowPortions } from "@/lib/cost-groups";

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

/** Where a list item (t) sits: the main task it's under, and how many subtasks it has itself. */
const TREE_COLS = `(select json_build_object('id', m.id, 'title', m.title) from public.todos m where m.id = t.parent_id) as main_task,
                (select count(*)::int from public.todos k where k.parent_id = t.id) as subtasks,
                (select count(*)::int from public.todos k where k.parent_id = t.id and k.done_at is null) as open_subtasks`;

// ---- the tools -------------------------------------------------------------

const getMyList: Tool = {
  name: "get_my_list",
  title: "My list",
  description:
    "The shared to-do list from the Today screen: what's planned for today or overdue (carried over), what's coming up, and what has no date. Items can be main tasks with subtasks under them: a subtask names its main_task, and a main task counts its subtasks and open_subtasks. Also lists sub punch items that are past due.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: (_a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const today = todayLocal();
      const open = await rows<R & { title: string; planned_for: string | null; due_date: string | null; assigned_sub_id: string | null }>(
        tx,
        `select t.id, t.title, t.kind, t.location, t.notes, t.due_date, t.planned_for, t.assigned_sub_id, t.created_at,
                t.source, t.external_ref as ref, p.name as job, s.name as sub, ${TREE_COLS}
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

// Intuit doesn't allow QuickBooks data to reach another company's service, and these tools answer
// an AI. Once a bill or client invoice is in QuickBooks, whether it's been paid comes from there,
// so the tools say only "In QuickBooks". The app's own pages still show it.
const NO_QBO_COSTS = "source <> 'quickbooks'";
/** What the job totals would be without costs read from QuickBooks. */
const spentHere = (jobId: string) =>
  `coalesce((select sum(c.amount) from public.cost_entries c where c.project_id = ${jobId} and c.${NO_QBO_COSTS} and public.cost_counts(c.category, c.cost_type)), 0) as spent`;
/** The same for the budget: lines copied or priced from a job with QuickBooks costs don't count. */
const budgetedHere = (jobId: string) =>
  `coalesce((select sum(b.budgeted_cost) from public.budget_lines b where b.project_id = ${jobId} and not b.from_quickbooks and public.cost_counts(coalesce(nullif(b.category, ''), b.name), null)), 0) as budgeted`;
const QBO_COSTS_NOTE =
  "Some numbers on these jobs came from QuickBooks and are left out of every number here, so spent, budget and drawn can be lower than on the app's Budget page. Say so, and point to the Budget page for the full number.";
/** Only whether there are any: never how many or how much. */
async function qboCostsNote(tx: Transaction, jobIds: unknown[]): Promise<{ left_out?: string }> {
  const [r] = await rows(tx, `select exists (select 1 from public.cost_entries where source = 'quickbooks' and project_id = any($1::uuid[]))
         or exists (select 1 from public.budget_lines where from_quickbooks and project_id = any($1::uuid[])) as yes`, [jobIds]);
  return r?.yes ? { left_out: QBO_COSTS_NOTE } : {};
}
const inQuickBooks = (entity: "sub_invoice" | "client_invoice", id: string) =>
  `exists (select 1 from public.qbo_links l where l.entity = '${entity}' and l.local_id = ${id}::text and l.qbo_id is not null and l.qbo_id <> 'csv')`;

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
        subInvoices: await q(`select i.id, i.amount, i.status from public.sub_invoices i where i.status = 'submitted' or (i.status = 'approved' and not ${inQuickBooks("sub_invoice", "i.id")})`),
        extraAsks: await q("select id, amount from public.sub_extra_requests where status = 'open'"),
        selections: await q("select id, project_id, item, status, due_date from public.selections where status <> 'approved'"),
        scopes: await q("select id, project_id, title, bid_due, status from public.scopes where status = 'bidding'"),
        bids: await q("select scope_id, status from public.sub_bids where status = 'submitted'"),
        contracts: await q("select id, sub_id, project_id, title, sent_at from public.subcontracts"),
        changeOrders: await q("select id, project_id, number, title, status, sent_at from public.change_orders where status = 'sent'"),
        clientInvoices: await q(`select i.id, i.project_id, i.number, i.due_date, i.status from public.client_invoices i where i.status = 'sent' and not ${inQuickBooks("client_invoice", "i.id")}`),
        ownerRequests: await q("select project_id, kind, title from public.owner_requests where status = 'open' order by created_at"),
        draws: await q("select id, project_id, number, status, submitted_at from public.draws where status = 'submitted'"),
        subs,
        tasks: (await q("select id, project_id, sub_id, name, start_date::text as start_date, end_date::text as end_date, status::text as status, percent_complete from public.schedule_tasks where status <> 'done' order by start_date")) as NeedsInput["tasks"],
        dateAnswers: (await q("select task_id, sub_id, start_date::text as start_date, end_date::text as end_date, can_make_it, note, by_office from public.task_date_answers")) as DateAnswer[],
      });
      const waiting = await rows(
        tx,
        `select w.id, w.title, w.waiting_for, w.contact, w.due_date::text as due_date, w.details, w.email_state, j.name as job,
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
                p.contract_price, ${budgetedHere("p.id")}, ${spentHere("p.id")}, t.last_log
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
        ...(await qboCostsNote(tx, jobs.map((j) => j.id))),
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
                p.contract_price, p.notes, ${budgetedHere("p.id")}, ${spentHere("p.id")}, t.last_log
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
        `select t.id, t.kind, t.title, t.location, t.due_date, t.planned_for, s.name as sub, ${TREE_COLS}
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
      const budget = await jobBudget(tx, id as string);
      const f = budget.forecast;
      return {
        ...(await qboCostsNote(tx, [id])),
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
    "Schedule tasks with start and end dates, status, % done, the sub doing it, whether that sub confirmed the dates (sub_dates) and what it waits on. Filter by job and by a date range (tasks that overlap the range). Leave job out for every job.",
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
                st.planned_days, s.name as sub, st.notes, st.sub_id,
                (select to_jsonb(a) from public.task_date_answers a where a.task_id = st.id) as answer
           from public.schedule_tasks st
           join public.projects p on p.id = st.project_id
           left join public.subs s on s.id = st.sub_id
          where ${where.join(" and ")}
          order by st.start_date nulls last, p.name, st.sort
          limit ${MAX_ROWS + 1}`,
        params,
      );
      return { today: todayLocal(), count: Math.min(tasks.length, MAX_ROWS), more: tasks.length > MAX_ROWS, tasks: tasks.slice(0, MAX_ROWS).map(({ sub_id, answer, ...t }) => {
        const a = answer as DateAnswer | null;
        const state = answerState({ ...t, sub_id } as AnswerTask, a, todayLocal());
        // Only for work that hasn't started: what the sub said about the dates.
        return state ? { ...t, sub_dates: SUB_DATES[state], ...(state === "no" && a?.note ? { sub_note: a.note } : {}) } : t;
      }) };
    }),
};

const SUB_DATES = { yes: "confirmed", no: "can't make it", moved: "dates moved, not confirmed again", none: "not confirmed" };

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
        invoices: await rows(tx, "select subcontract_id, sub_id, amount::float8 as amount, status::text as status, is_retainage_release, extra_amount::float8 as extra_amount from public.sub_invoices"),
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
       t.done_at, t.done_by_name, t.source, t.external_ref as ref, t.assigned_sub_id, t.updated_at, p.name as job, t.project_id, t.parent_id,
       ${TREE_COLS}
  from public.todos t left join public.projects p on p.id = t.project_id`;

function shapeItem(ctx: Ctx, t: R) {
  return {
    id: t.id,
    title: t.title,
    job: t.job ?? "General",
    due_date: t.due_date ?? null,
    planned_for: t.planned_for ?? null,
    notes: t.notes ?? null,
    main_task: t.main_task ?? null,
    subtasks: t.subtasks,
    open_subtasks: t.open_subtasks,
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

/** The open main task named by main_task (an id, or its title), or null for "none". undefined = not given. */
async function findMain(tx: Transaction, a: Args, projectId?: string | null): Promise<R | null | undefined> {
  const m = str(a, "main_task", 500);
  if (m === undefined) return undefined;
  if (m.toLowerCase() === "none") return null;
  let found: R[];
  if (UUID.test(m)) found = await rows(tx, `${ITEM_SQL} where t.id = $1`, [m]);
  else {
    const like = `%${m.replace(/[%_\\]/g, "\\$&")}%`;
    found = await rows(
      tx,
      `${ITEM_SQL} where t.done_at is null and t.parent_id is null and t.assigned_sub_id is null and t.title ilike $1
         and (not $2::boolean or t.project_id is not distinct from $3::uuid) order by t.created_at limit 6`,
      [like, projectId !== undefined, projectId ?? null],
    );
    const exact = found.filter((f) => String(f.title).toLowerCase() === m.toLowerCase());
    if (exact.length === 1) found = exact;
  }
  if (!found.length) throw new ToolInputError(`No open item matches the main task "${m}". Give its id from get_my_list, or add it first.`);
  if (found.length > 1) throw new ToolInputError(`"${m}" matches more than one item: ${found.map((f) => `${f.title} (${f.id})`).join("; ")}. Give the id.`);
  const main = found[0];
  if (main.parent_id) throw new ToolInputError(`"${main.title}" is a subtask itself, so it can't have subtasks.`);
  if (main.assigned_sub_id) throw new ToolInputError(`"${main.title}" is assigned to a sub, so it can't be a main task.`);
  if (main.done_at) throw new ToolInputError(`"${main.title}" is already done. Mark it not done first.`);
  return main;
}

/** Stops with a plain message when this item can't go under that main task. */
function checkUnder(item: R, main: R) {
  if (item.id === main.id) throw new ToolInputError("An item can't be its own subtask.");
  if (item.subtasks) throw new ToolInputError(`"${item.title}" has subtasks of its own, so it can't go under another task.`);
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
    "Add one item to the shared list on the Today screen (everyone on staff sees it), on a job or as General. Give ref (the task's link in Claude) so it is never added twice: if an item already has that ref, or an open item on the same job has the same title, that item is returned instead of a new one. Give main_task to add it as a subtask under a bigger task; an open item with the same title that has no main task yet is put under it (status put_under_main_task).",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "What needs doing, in plain words." },
      job: { type: "string", description: 'Job number, name or address. Leave out or say "general" for no job.' },
      due_date: { type: "string", description: "Due date, YYYY-MM-DD (Alaska time). Optional." },
      planned_for: { type: "string", description: "Day to put it on, YYYY-MM-DD. Optional; without either date it sits under No date." },
      notes: { type: "string", description: "Optional notes." },
      ref: { type: "string", description: "The task's link in Claude, so the two stay tied together." },
      main_task: { type: "string", description: "Optional. The bigger task this is a step of: its id or title. The subtask goes on the same job. One level only." },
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
      const job = await jobOrGeneral(tx, a);

      if (ref) {
        const linked = await rows(tx, `${ITEM_SQL} where t.external_ref = $1`, [ref]);
        if (linked.length) return { status: "already_linked", item: shapeItem(ctx, linked[0]) };
      }
      const main = (await findMain(tx, a, job)) ?? null;
      if (main && job !== undefined && job !== main.project_id) throw new ToolInputError(`"${main.title}" is on ${main.job ?? "General"}. A subtask goes on the same job, so leave job out.`);
      const projectId = main ? (main.project_id as string | null) : (job ?? null);
      const same = await rows(
        tx,
        `${ITEM_SQL} where t.done_at is null and t.assigned_sub_id is null and lower(t.title) = lower($1)
           and t.project_id is not distinct from $2
           and ($3::uuid is null or (t.id <> $3::uuid and (t.parent_id is null or t.parent_id = $3::uuid)))
         order by (t.parent_id is not null) desc, t.created_at limit 1`,
        [title, projectId, main?.id ?? null],
      );
      if (same.length && main && !same[0].parent_id) {
        checkUnder(same[0], main);
        await tx.query(
          `update public.todos set parent_id = $1, external_ref = coalesce(external_ref, $2::text),
             source = case when $2::text is null then source else coalesce(source, 'claude') end where id = $3`,
          [main.id, ref ?? null, same[0].id],
        );
        const [item] = await rows(tx, `${ITEM_SQL} where t.id = $1`, [same[0].id]);
        return { status: "put_under_main_task", item: shapeItem(ctx, item) };
      }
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
        `insert into public.todos (title, project_id, kind, due_date, planned_for, notes, source, external_ref, parent_id)
         values ($1, $2, 'todo', $3, $4, $5, 'claude', $6, $7) returning id`,
        [title, projectId, due, planned, notes, ref ?? null, main?.id ?? null],
      );
      const [item] = await rows(tx, `${ITEM_SQL} where t.id = $1`, [made.id]);
      return { status: "added", item: shapeItem(ctx, item) };
    }),
};

const setItemDone: Tool = {
  name: "set_item_done",
  title: "Mark list item done",
  writes: true,
  description: "Mark one list item done, or not done again (done: false). Find it by id or by ref. A main task can only be marked done once all its subtasks are.",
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
      if (done && item.open_subtasks) {
        const left = await rows(tx, "select title from public.todos where parent_id = $1 and done_at is null order by created_at", [item.id]);
        throw new ToolInputError(`"${item.title}" still has open subtasks: ${left.map((l) => l.title).join("; ")}. Finish those first.`);
      }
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
    'Change one list item\'s day, due date, job or main task. Find it by id or by ref. Only what you give changes; "none" clears a date or takes it out from under its main task, and job "general" takes it off a job. Subtasks are always on their main task\'s job and move with it.',
  inputSchema: {
    type: "object",
    properties: {
      ...itemArgs,
      planned_for: { type: "string", description: 'Day to put it on, YYYY-MM-DD, or "none".' },
      due_date: { type: "string", description: 'Due date, YYYY-MM-DD, or "none".' },
      job: { type: "string", description: 'Job number, name or address, or "general".' },
      main_task: { type: "string", description: 'Put it under this main task (its id or title), or "none" to stand on its own.' },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const item = await findItem(tx, a);
      const planned = dayOrNone(a, "planned_for");
      const due = dayOrNone(a, "due_date");
      const job = await jobOrGeneral(tx, a);
      const main = await findMain(tx, a, job);
      if (planned === undefined && due === undefined && job === undefined && main === undefined) throw new ToolInputError("Give planned_for, due_date, job or main_task to change.");
      if (main) {
        checkUnder(item, main);
        if (job !== undefined && job !== main.project_id) throw new ToolInputError(`"${main.title}" is on ${main.job ?? "General"}. A subtask goes on the same job, so leave job out.`);
      } else if (main === undefined && item.parent_id && job !== undefined && job !== item.project_id) {
        throw new ToolInputError(`"${item.title}" is a subtask of "${(item.main_task as { title: string }).title}". Move the main task, or give main_task "none" too.`);
      }
      await tx.query(
        `update public.todos set
           planned_for = case when $1 then $2::date else planned_for end,
           due_date = case when $3 then $4::date else due_date end,
           project_id = case when $5 then $6::uuid else project_id end,
           parent_id = case when $8 then $9::uuid else parent_id end
         where id = $7`,
        [planned !== undefined, planned ?? null, due !== undefined, due ?? null, job !== undefined, job ?? null, item.id, main !== undefined, main?.id ?? null],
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

// ---- tracked emails ---------------------------------------------------------
// Claude reads the mailbox (its own mail connector, never this app) and keeps
// these up to date. Each is a "Waiting on" item tied to one email conversation.

const EMAIL_STATES = Object.keys(EMAIL_TAG) as EmailState[];
/** Days until it's due when nobody says: chase a promise or an unanswered email tomorrow, their reply in 5 days. */
const EMAIL_DUE_DAYS: Record<EmailState, number> = { answer: 1, promised: 1, their_turn: 5 };

const EMAIL_SQL = `select w.id, w.title, w.details, w.waiting_for, w.contact, w.link, w.due_date::text as due_date, w.done_at, w.done_by_name,
       w.email_key, w.email_from, w.email_subject, w.email_at, w.email_state, j.name as job,
       coalesce(nullif(p.full_name, ''), p.email) as owner
  from public.waiting_items w
  left join public.projects j on j.id = w.project_id
  left join public.profiles p on p.id = w.owner_id`;

function shapeEmail(ctx: Ctx, w: R) {
  const { done_at, done_by_name, email_key, email_from, email_subject, email_at, email_state, link: email_link, ...rest } = w;
  return {
    ...rest,
    owner: w.owner ?? "nobody",
    conversation_id: email_key,
    from: email_from,
    subject: email_subject,
    last_message_at: email_at,
    state: email_state,
    email_link,
    done: !!done_at,
    done_at: done_at ?? null,
    done_by: done_by_name ?? null,
    link: link(ctx, `/waiting/${w.id}`),
  };
}

const viaClaude = (ctx: Ctx) => `${ctx.who || "Someone"} (via Claude)`.slice(0, 120);
const emailNote = (tx: Transaction, ctx: Ctx, id: unknown, body: string) =>
  tx.query("insert into public.waiting_item_notes (item_id, body, by_name) values ($1, $2, $3)", [id, body, viaClaude(ctx)]);

const getTrackedEmails: Tool = {
  name: "get_tracked_emails",
  title: "Tracked emails",
  description:
    "Email conversations being tracked on the to-do list: ones to answer, ones where we said we'd get back to them, and ones waiting on their reply. Each has its conversation_id, state, due date and owner. Also the ones finished in the last 30 days, so they aren't added again.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: (_a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const found = await rows(
        tx,
        `${EMAIL_SQL} where w.email_key is not null and (w.done_at is null or w.done_at > now() - interval '30 days')
          order by w.due_date nulls last, w.created_at limit ${MAX_ROWS}`,
      );
      return {
        today: todayLocal(),
        open: found.filter((w) => !w.done_at).map((w) => shapeEmail(ctx, w)),
        finished: found.filter((w) => w.done_at).map((w) => shapeEmail(ctx, w)),
        link: link(ctx, "/list?show=email"),
      };
    }),
};

const trackEmail: Tool = {
  name: "track_email",
  title: "Track an email",
  writes: true,
  description:
    "Put an email conversation on the to-do list, or update the one already there (one item per conversation_id). state says whose move it is: answer = they wrote and nobody answered; promised = we replied that we'd send or do something and haven't yet; their_turn = we're waiting on their reply. An item changes only when there is a newer message than the one it knows about, so what people edited stays. One marked done only comes back if a newer message came in after that. Give item_id to tie the email to a Waiting on item that is already on the list instead of adding a second one. Summarize; don't paste the email.",
  inputSchema: {
    type: "object",
    properties: {
      conversation_id: { type: "string", description: "The mailbox's id for the whole conversation (Outlook conversationId, Gmail thread id)." },
      state: { type: "string", enum: EMAIL_STATES, description: "answer, promised or their_turn." },
      title: { type: "string", description: "What needs doing, in plain words, e.g. Send DEC the operator contract." },
      from: { type: "string", description: "The other side: name and company or agency." },
      last_message_at: { type: "string", description: "When the newest message in the conversation was sent, from either side, like 2026-12-18T01:08:53Z." },
      subject: { type: "string", description: "The email's subject line." },
      contact: { type: "string", description: "Their email address or phone." },
      email_link: { type: "string", description: "The web link that opens the email." },
      details: { type: "string", description: "What they asked for and what was promised, in a few plain lines." },
      due_date: { type: "string", description: "YYYY-MM-DD (Alaska time). Use the date they asked for. Left out: tomorrow, or 5 days for their_turn." },
      job: { type: "string", description: 'Job number, name or address. Leave out or say "general" for no job.' },
      item_id: { type: "string", description: "Optional. An open Waiting on item (from get_needs_attention) this email belongs to." },
    },
    required: ["conversation_id", "state", "title", "from", "last_message_at"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const need = (k: string, max: number) => {
        const v = str(a, k, max);
        if (!v) throw new ToolInputError(`${k} is needed.`);
        return v;
      };
      const rawKey = need("conversation_id", 1001);
      if (rawKey.length > 1000) throw new ToolInputError("conversation_id is too long.");
      const state = need("state", 20) as EmailState;
      if (!EMAIL_STATES.includes(state)) throw new ToolInputError(`state must be ${EMAIL_STATES.join(", ")}.`);
      const title = need("title", 300);
      const from = need("from", 200);
      const when = need("last_message_at", 40);
      // Needs its own time zone, or the server would guess one.
      const at = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(when) ? new Date(when) : new Date(NaN);
      if (Number.isNaN(at.getTime())) throw new ToolInputError("last_message_at must be a time like 2026-12-18T01:08:53Z.");
      const subject = str(a, "subject", 300) ?? null;
      const contact = str(a, "contact", 200) ?? null;
      const rawLink = str(a, "email_link", 2000) ?? null;
      const url = cleanLink(rawLink);
      if (rawLink && !url) throw new ToolInputError("email_link must start with https://.");
      const details = str(a, "details", 4000) ?? null;
      const due = isoDay(a, "due_date") ?? null;
      const job = await jobOrGeneral(tx, a);
      const itemId = str(a, "item_id", 40);
      if (itemId && !UUID.test(itemId)) throw new ToolInputError("item_id must be an id from get_needs_attention.");

      const get = async (id: unknown) => shapeEmail(ctx, (await rows(tx, `${EMAIL_SQL} where w.id = $1`, [id]))[0]);
      const values = [title, details, from, contact, url, due, rawKey, subject, at.toISOString(), state];

      const [known] = await rows(tx, `${EMAIL_SQL} where w.email_key = $1`, [rawKey]);
      if (known) {
        if (itemId && itemId !== known.id) throw new ToolInputError(`That conversation is already on "${known.title}" (${known.id}).`);
        const newer = at.getTime() > new Date(known.email_at as string).getTime();
        // Marked done by hand means "I dealt with it", so only a message after that brings it back.
        if (known.done_at && at.getTime() <= new Date(known.done_at as string).getTime()) return { status: "already_done", item: await get(known.id) };
        if (!newer) return { status: known.done_at ? "already_done" : "already_tracked", item: await get(known.id) };
        await tx.query(
          `update public.waiting_items set title = $1, details = coalesce($2, details), waiting_for = $3, contact = coalesce($4, contact), link = coalesce($5, link),
             due_date = coalesce($6::date, $12::date), email_from = $3, email_subject = coalesce($8, email_subject), email_at = $9, email_state = $10,
             project_id = case when $13 then $14::uuid else project_id end, done_at = null, done_by_name = null
           where id = $11 and email_key = $7`,
          [...values, known.id, todayLocal(EMAIL_DUE_DAYS[state]), job !== undefined, job ?? null],
        );
        await emailNote(tx, ctx, known.id, `${EMAIL_TAG[state]}: ${title}`);
        return { status: known.done_at ? "reopened" : "updated", item: await get(known.id) };
      }

      if (itemId) {
        // Someone wrote this item, so keep their words, due date and job.
        const [item] = await rows(tx, "select id, title, email_key, done_at from public.waiting_items where id = $1", [itemId]);
        if (!item) throw new ToolInputError("No Waiting on item has that id.");
        if (item.done_at) throw new ToolInputError(`"${item.title}" is already done.`);
        if (item.email_key) throw new ToolInputError(`"${item.title}" is already tied to another email conversation.`);
        await tx.query(
          `update public.waiting_items set email_key = $2, email_from = $3, email_subject = $4, email_at = $5, email_state = $6,
             link = coalesce(link, $7), contact = coalesce(contact, $8), due_date = coalesce(due_date, $9::date, $10::date) where id = $1`,
          [itemId, rawKey, from, subject, at.toISOString(), state, url, contact, due, todayLocal(EMAIL_DUE_DAYS[state])],
        );
        await emailNote(tx, ctx, itemId, `Tied to the email from ${from}`);
        return { status: "tied_to_item", item: await get(itemId) };
      }

      // Whoever's mailbox it is has the ball. Two checks at once still make one item.
      const [made] = await rows<{ id: string }>(
        tx,
        `insert into public.waiting_items (title, details, waiting_for, contact, link, due_date, email_key, email_from, email_subject, email_at, email_state, project_id, owner_id)
         values ($1, $2, $3, $4, $5, coalesce($6::date, $11::date), $7, $3, $8, $9, $10, $12, auth.uid())
         on conflict (email_key) where email_key is not null do nothing returning id`,
        [...values, todayLocal(EMAIL_DUE_DAYS[state]), job ?? null],
      );
      if (!made) throw new ToolInputError("That conversation is already being tracked by someone else here.");
      return { status: "added", item: await get(made.id) };
    }),
};

const finishEmail: Tool = {
  name: "finish_email",
  title: "Finish a tracked email",
  writes: true,
  description:
    "Mark a tracked email done because the conversation shows nothing is left to do: the answer or the promised things were sent, or the other side said it's settled. Say in note what shows that. Finding no reply is not a reason to finish it.",
  inputSchema: {
    type: "object",
    properties: {
      conversation_id: { type: "string", description: "The tracked conversation's id (from get_tracked_emails)." },
      note: { type: "string", description: "What shows it's done, e.g. Riston sent all three items Dec 23." },
    },
    required: ["conversation_id", "note"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const key = str(a, "conversation_id", 1000);
      const note = str(a, "note", 1000);
      if (!key || !note) throw new ToolInputError("conversation_id and note are needed.");
      const [w] = await rows(tx, `${EMAIL_SQL} where w.email_key = $1`, [key]);
      if (!w) throw new ToolInputError("No tracked email has that conversation_id.");
      if (w.done_at) return { status: "already_done", item: shapeEmail(ctx, w) };
      await emailNote(tx, ctx, w.id, note);
      await tx.query("update public.waiting_items set done_at = now(), done_by_name = $2 where id = $1", [w.id, viaClaude(ctx)]);
      return { status: "done", item: shapeEmail(ctx, (await rows(tx, `${EMAIL_SQL} where w.id = $1`, [w.id]))[0]) };
    }),
};

// ---- money, bids and subs (read-only) --------------------------------------

const r2 = (n: number) => Math.round(n * 100) / 100;
const perSf = (amount: number, sf: number | null) => (sf && sf > 0 ? r2(amount / sf) : null);

/** One job's budget rows, the same numbers as its Budget page. */
async function jobBudget(tx: Transaction, projectId: string) {
  const lines = await rows(tx, "select id, name, category, sort, case when from_quickbooks then 0 else budgeted_cost end as budgeted_cost, committed_cost, source, finished from public.budget_lines where project_id = $1 order by sort, created_at", [projectId]);
  const costs = await rows(tx, "select budget_line_id, category, cost_type, amount from public.cost_entries where project_id = $1 and source <> 'quickbooks'", [projectId]);
  const drawLines = await rows(
    tx,
    `select dl.budget_line_id, dl.amount from public.draw_lines dl join public.draws d on d.id = dl.draw_id
      where d.project_id = $1 and d.status in ('submitted', 'funded')
        -- A draw is filled in from what's been spent, so it would give QuickBooks amounts away.
        and not exists (select 1 from public.cost_entries where project_id = $1 and source = 'quickbooks')`,
    [projectId],
  );
  const contracts = await rows(tx, "select id, budget_line_id, amount from public.subcontracts where project_id = $1", [projectId]);
  const billedInvoices = await rows(tx, "select subcontract_id, amount from public.sub_invoices where project_id = $1 and status in ('approved', 'paid')", [projectId]);
  const status = await rows(tx, "select status from public.projects where id = $1", [projectId]);
  return buildBudget({ lines, costs, drawLines, contracts, billedInvoices, jobDone: status[0]?.status === "done" });
}

const getJobCosts: Tool = {
  name: "get_job_costs",
  title: "Job costs",
  description:
    "What one job cost: budget, committed (signed sub contracts), spent and left per cost category, the same numbers as the job's Budget page. Also totals by cost type (land, hard costs, soft costs, interest, loan fees and financing, insurance and taxes, site running costs), dollars per square foot, and the vendors paid the most. Costs marked Not job cost (rental operations) are left out of every number and shown apart under not_job_cost.",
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
      const [p] = await rows(tx, "select id, number, name, status, square_feet, units, project_type from public.projects where id = $1", [id]);
      const sf = p.square_feet ? Number(p.square_feet) : null;
      const b = await jobBudget(tx, id as string);
      const vendors = await rows(
        tx,
        `select coalesce(nullif(trim(vendor), ''), 'No vendor') as vendor, sum(amount)::float8 as total, count(*)::int as bills
           from public.cost_entries where project_id = $1 and ${NO_QBO_COSTS} and public.cost_counts(category, cost_type) group by 1 order by 2 desc limit 15`,
        [id],
      );
      return {
        ...(await qboCostsNote(tx, [id])),
        job: {
          number: p.number,
          name: p.name,
          status: PROJECT_STATUS_LABEL[p.status as ProjectStatus] ?? p.status,
          square_feet: sf,
          units: p.units ?? null,
          type: p.project_type ?? null,
          link: link(ctx, `/projects/${id}/budget`),
        },
        totals: { ...b.totals, spent: b.totals.actual, spent_per_sf: perSf(b.totals.actual, sf), budget_per_sf: perSf(b.totals.budget, sf) },
        by_cost_type: b.byType
          .filter((t) => t.budget || t.spent)
          .map((t) => ({ cost_type: TYPE_LABEL[t.type], budget: t.budget, spent: t.spent, spent_per_sf: perSf(t.spent, sf) })),
        categories: b.rows.slice(0, MAX_ROWS).map((r) => {
          const types = Object.entries(r.spentByType).filter(([, v]) => v);
          return {
            category: r.label,
            cost_type: TYPE_LABEL[defaultType(r.label)],
            budget: r.budget,
            committed: r.committed,
            spent: r.actual,
            left: r.remaining,
            spent_per_sf: perSf(r.actual, sf),
            // Only when some of this category's bills were moved to another type.
            ...(types.length > 1 || (types.length === 1 && types[0][0] !== defaultType(r.label))
              ? { spent_by_type: Object.fromEntries(types.map(([t, v]) => [TYPE_LABEL[t as keyof typeof TYPE_LABEL], v])) }
              : {}),
          };
        }),
        not_job_cost: b.excluded.count || b.excluded.budget
          ? { note: "Left out of every number above.", spent: b.excluded.actual, budget: b.excluded.budget, bills: b.excluded.count }
          : undefined,
        top_vendors: vendors,
        note: sf ? undefined : "This job has no square feet entered, so there are no per-sf numbers.",
      };
    }),
};

const compareCosts: Tool = {
  name: "compare_costs",
  title: "Compare costs across jobs",
  description:
    "Dollars per square foot across jobs: each job's total and hard cost per sf, and, when a category is given (for example drywall, framing, concrete), what that category cost on each job and per sf, with the average. Homes and commercial buildings are averaged apart. By default only jobs marked for pricing in the bid helper; jobs: all for every job with square feet.",
  inputSchema: {
    type: "object",
    properties: {
      category: { type: "string", description: "Part of a cost category name, e.g. drywall. Leave out for totals only." },
      cost_type: { type: "string", enum: COST_TYPE_NAMES, description: "Only this cost type. Construction means hard + soft costs; Loan and financing means interest + loan fees." },
      jobs: { type: "string", enum: ["pricing", "all"], description: "pricing (default) = jobs ticked 'use in the bid helper'; all = every job." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const category = str(a, "category", 80)?.toLowerCase();
      const typeName = str(a, "cost_type");
      const types = typeName ? parseCostTypes(typeName) : null;
      if (typeName && !types) throw new ToolInputError(`cost_type must be one of: ${COST_TYPE_NAMES.join(", ")}.`);
      const which = str(a, "jobs") ?? "pricing";
      if (!["pricing", "all"].includes(which)) throw new ToolInputError("jobs must be pricing or all.");
      const jobs = await rows(
        tx,
        `select id, number, name, status, square_feet, project_type, use_for_pricing, pricing_basis from public.projects
          ${which === "pricing" ? "where use_for_pricing" : ""} order by number desc limit ${MAX_ROWS}`,
      );
      const out: R[] = [];
      const missingSf: string[] = [];
      for (const j of jobs) {
        const sf = j.square_feet ? Number(j.square_feet) : null;
        if (!sf) {
          missingSf.push(`#${j.number} ${j.name}`);
          continue;
        }
        const b = await jobBudget(tx, j.id as string);
        const useBudget = j.pricing_basis === "budget";
        // A row's dollars in the wanted types: its budget goes by the category's type; what was spent, by each bill's type.
        const val = (r: (typeof b.rows)[number], want: string[] | null) =>
          useBudget
            ? !want || want.includes(defaultType(r.label)) ? r.budget : 0
            : rowPortions(r, r.actual).filter((p) => !want || want.includes(p.type)).reduce((s, p) => s + p.amount, 0);
        const total = b.rows.reduce((s, r) => s + val(r, types), 0);
        const hard = b.rows.reduce((s, r) => s + val(r, ["hard"]), 0);
        const hits = category ? b.rows.filter((r) => r.label.toLowerCase().includes(category) && (!types || types.includes(defaultType(r.label)) || val(r, types))) : [];
        const catTotal = hits.reduce((s, r) => s + val(r, types), 0);
        out.push({
          job: `#${j.number} ${j.name}`,
          status: PROJECT_STATUS_LABEL[j.status as ProjectStatus] ?? j.status,
          type: j.project_type ?? null,
          square_feet: sf,
          numbers_from: useBudget ? "budget" : "actual costs",
          total: r2(total),
          total_per_sf: perSf(total, sf),
          hard_cost_per_sf: perSf(hard, sf),
          ...(category
            ? { category_matches: hits.map((h) => h.label), category_total: r2(catTotal), category_per_sf: catTotal ? perSf(catTotal, sf) : null }
            : {}),
          link: link(ctx, `/projects/${j.id}/budget`),
        });
      }
      const withCat = out.filter((o) => typeof o.category_per_sf === "number") as (R & { category_per_sf: number })[];
      const withTotal = out.filter((o) => typeof o.total_per_sf === "number" && (o.total as number) > 0) as (R & { total_per_sf: number })[];
      const avg = (xs: number[]) => (xs.length ? r2(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
      // Homes and commercial buildings are never averaged together.
      const typeOf = (o: R) => o.type as string | null;
      const mixed = mixesKinds(out.map(typeOf));
      const kinds = [...new Set(out.map((o) => pricingGroup(typeOf(o))))];
      const ofKind = <T extends R>(xs: T[], k: string) => xs.filter((o) => pricingGroup(typeOf(o)) === k);
      return {
        ...(await qboCostsNote(tx, jobs.map((j) => j.id))),
        jobs: out,
        average_total_per_sf: mixed ? null : avg(withTotal.map((o) => o.total_per_sf)),
        ...(category ? { category, average_category_per_sf: mixed ? null : avg(withCat.map((o) => o.category_per_sf)), jobs_with_category: withCat.length } : {}),
        ...(mixed
          ? {
              averages_by_kind: kinds.map((k) => ({
                kind: k,
                average_total_per_sf: avg(ofKind(withTotal, k).map((o) => o.total_per_sf)),
                ...(category ? { average_category_per_sf: avg(ofKind(withCat, k).map((o) => o.category_per_sf)) } : {}),
              })),
              note: "These jobs are different kinds of building, so there is no overall average. Use the average for the kind being asked about.",
            }
          : {}),
        jobs_missing_square_feet: missingSf,
      };
    }),
};

const getBids: Tool = {
  name: "get_bids",
  title: "Bids on a job",
  description:
    "A job's bid packages: who was invited and what they answered, every bid with its amount and $/sf, what each bid left out of the scope checklist or priced separately, and who was awarded at what contract amount. Optionally one trade only.",
  inputSchema: {
    type: "object",
    properties: {
      job: { type: "string", description: "Job number (12 or #12), id, or part of its name or address." },
      trade: { type: "string", description: "Only packages whose trade or title contains this, e.g. framing." },
    },
    required: ["job"],
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const ref = str(a, "job");
      if (!ref) throw new ToolInputError("Say which job.");
      const { id } = await findJob(tx, ref);
      const trade = str(a, "trade", 80);
      const [p] = await rows(tx, "select name, square_feet from public.projects where id = $1", [id]);
      const sf = p.square_feet ? Number(p.square_feet) : null;
      const like = trade ? `%${trade.replace(/[%_\\]/g, "\\$&")}%` : null;
      const scopes = await rows(
        tx,
        `select id, title, trade, status, bid_due::text as bid_due from public.scopes
          where project_id = $1 ${like ? "and (trade ilike $2 or title ilike $2)" : ""} order by created_at`,
        like ? [id, like] : [id],
      );
      const ids = scopes.map((s) => s.id as string);
      if (!ids.length) return { job: p.name, packages: [], note: trade ? `No packages match "${trade}".` : "This job has no bid packages." };
      const invites = await rows(
        tx,
        `select i.scope_id, s.name as sub, i.sent_at, i.viewed_at, i.response, i.response_note
           from public.scope_invites i join public.subs s on s.id = i.sub_id where i.scope_id = any($1::uuid[]) order by s.name`,
        [ids],
      );
      const bids = await rows(
        tx,
        `select b.id, b.scope_id, s.name as sub, b.amount::float8 as amount, b.status, b.notes, b.exclusions, b.submitted_at
           from public.sub_bids b join public.subs s on s.id = b.sub_id where b.scope_id = any($1::uuid[]) order by b.amount`,
        [ids],
      );
      const answers = await rows(
        tx,
        `select a.bid_id, i.label, a.answer, a.amount::float8 as amount from public.bid_item_answers a
           join public.scope_items i on i.id = a.item_id where a.bid_id = any($1::uuid[]) and a.answer <> 'in' order by i.sort`,
        [bids.map((b) => b.id as string)],
      );
      const contracts = await rows(
        tx,
        "select c.scope_id, s.name as sub, c.amount::float8 as amount, c.signed_at from public.subcontracts c join public.subs s on s.id = c.sub_id where c.scope_id = any($1::uuid[])",
        [ids],
      );
      const BID = { submitted: "In", awarded: "Awarded", not_selected: "Not picked", withdrawn: "Withdrawn" } as Record<string, string>;
      return {
        job: p.name,
        square_feet: sf,
        packages: scopes.map((s) => {
          const mine = bids.filter((b) => b.scope_id === s.id);
          const amounts = mine.filter((b) => b.status !== "withdrawn").map((b) => Number(b.amount));
          return {
            package: s.title,
            trade: s.trade ?? null,
            status: { draft: "Draft (not sent)", bidding: "Out for bids", awarded: "Awarded", closed: "Closed" }[s.status as string] ?? s.status,
            bids_due: s.bid_due ?? null,
            invited: invites
              .filter((i) => i.scope_id === s.id)
              .map((i) => ({ sub: i.sub, opened: !!i.viewed_at, answer: i.response === "will_bid" ? "Will bid" : i.response === "wont_bid" ? "Won't bid" : null, note: i.response_note ?? null })),
            bids: mine.map((b) => ({
              sub: b.sub,
              amount: b.amount,
              per_sf: perSf(Number(b.amount), sf),
              status: BID[b.status as string] ?? b.status,
              left_out: answers.filter((x) => x.bid_id === b.id && x.answer === "out").map((x) => x.label),
              priced_separately: answers.filter((x) => x.bid_id === b.id && x.answer === "price").map((x) => ({ item: x.label, amount: x.amount })),
              exclusions: b.exclusions ?? null,
              notes: b.notes ?? null,
            })),
            spread: amounts.length > 1 ? { low: Math.min(...amounts), high: Math.max(...amounts) } : null,
            awarded: contracts.filter((c) => c.scope_id === s.id).map((c) => ({ sub: c.sub, contract: c.amount, signed: !!c.signed_at })),
          };
        }),
        link: link(ctx, `/projects/${id}/scopes`),
      };
    }),
};

const getSubs: Tool = {
  name: "get_subs",
  title: "Subs",
  description:
    "Subcontractors with their trade and contact, what paperwork is missing or expired (insurance, workers comp, W-9: missing paperwork stops their invoices), when it runs out, and their money with us: contracts, billed, paid and waiting. Filter by trade or name, or problems_only for subs with missing or expiring paperwork.",
  inputSchema: {
    type: "object",
    properties: {
      trade: { type: "string", description: "Only subs whose trade contains this, e.g. electric." },
      name: { type: "string", description: "Only subs whose name contains this." },
      problems_only: { type: "boolean", description: "Only subs with paperwork missing, expired or running out in the next 30 days." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const trade = str(a, "trade", 80);
      const name = str(a, "name", 80);
      const problems = a.problems_only === true;
      const today = todayLocal();
      const in30 = todayLocal(30);
      const esc = (v: string) => `%${v.replace(/[%_\\]/g, "\\$&")}%`;
      const where: string[] = [];
      const params: unknown[] = [];
      if (trade) where.push(`s.trade ilike $${params.push(esc(trade))}`);
      if (name) where.push(`s.name ilike $${params.push(esc(name))}`);
      const subs = await rows(
        tx,
        `select s.id, s.name, s.trade, s.contact_name, s.email, s.phone, s.insurance_expires::text as insurance_expires,
                s.workers_comp_expires::text as workers_comp_expires, s.workers_comp_exempt, s.w9_received,
                coalesce(public.sub_paperwork_missing(s.id), '{}') as missing
           from public.subs s ${where.length ? "where " + where.join(" and ") : ""} order by s.name limit ${MAX_ROWS}`,
        params,
      );
      const money = await rows(
        tx,
        `select c.sub_id, count(distinct c.project_id)::int as jobs, sum(c.amount)::float8 as contracts
           from public.subcontracts c group by c.sub_id`,
      );
      const inv = await rows(
        tx,
        `select sub_id, sum(amount) filter (where status <> 'rejected')::float8 as billed,
                sum(amount) filter (where status = 'paid' and not in_qb)::float8 as paid,
                sum(amount) filter (where status = 'submitted' or (status = 'approved' and not in_qb))::float8 as waiting,
                sum(amount) filter (where status in ('approved', 'paid') and in_qb)::float8 as in_quickbooks
           from (select i.sub_id, i.amount, i.status, ${inQuickBooks("sub_invoice", "i.id")} as in_qb from public.sub_invoices i) x group by sub_id`,
      );
      const soon = (d: unknown) => typeof d === "string" && d >= today && d <= in30;
      const list = subs.map((s) => {
        const m = money.find((x) => x.sub_id === s.id);
        const i = inv.find((x) => x.sub_id === s.id);
        const running_out = [
          soon(s.insurance_expires) ? `Liability insurance ends ${s.insurance_expires}` : null,
          !s.workers_comp_exempt && soon(s.workers_comp_expires) ? `Workers comp ends ${s.workers_comp_expires}` : null,
        ].filter(Boolean);
        return {
          name: s.name,
          trade: s.trade ?? null,
          contact: s.contact_name ?? null,
          email: s.email ?? null,
          phone: s.phone ?? null,
          paperwork_missing: s.missing as string[],
          paperwork_running_out: running_out,
          insurance_ends: s.insurance_expires ?? null,
          workers_comp: s.workers_comp_exempt ? "No employees" : (s.workers_comp_expires ?? null),
          w9: !!s.w9_received,
          jobs: m?.jobs ?? 0,
          contracts: r2(Number(m?.contracts ?? 0)),
          billed: r2(Number(i?.billed ?? 0)),
          paid: r2(Number(i?.paid ?? 0)),
          waiting_to_be_paid: r2(Number(i?.waiting ?? 0)),
          in_quickbooks: r2(Number(i?.in_quickbooks ?? 0)),
          link: link(ctx, `/subs/${s.id}`),
        };
      });
      const shown = problems ? list.filter((s) => s.paperwork_missing.length || s.paperwork_running_out.length) : list;
      return { today, count: shown.length, subs: shown };
    }),
};

const getBills: Tool = {
  name: "get_bills",
  title: "Sub bills",
  description:
    "Sub invoices (bills) from the Bills page: to approve, to pay, paid or sent back, with the sub, job, invoice number and date, amount, check number and paid date, and lien waiver status. Default: everything still open (to approve and to pay). A bill already sent to QuickBooks shows as In QuickBooks: whether it was paid is on the Bills page, not here.",
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["open", "to_approve", "to_pay", "paid", "in_quickbooks", "sent_back", "all"], description: "open (default) = to approve + to pay." },
      job: { type: "string", description: "Only this job: number, id, or part of its name." },
      sub: { type: "string", description: "Only subs whose name contains this." },
      days: { type: "number", description: "Only bills dated in the last this many days (1 to 730)." },
    },
    additionalProperties: false,
  },
  run: (a, ctx) =>
    asUser(ctx.userId, async (tx) => {
      const status = str(a, "status") ?? "open";
      const map: Record<string, string[]> = {
        open: ["submitted", "approved"],
        to_approve: ["submitted"],
        to_pay: ["approved"],
        paid: ["paid"],
        in_quickbooks: ["approved", "paid"],
        sent_back: ["rejected"],
        all: ["submitted", "approved", "paid", "rejected"],
      };
      if (!map[status]) throw new ToolInputError("status must be open, to_approve, to_pay, paid, in_quickbooks, sent_back or all.");
      const params: unknown[] = [map[status]];
      const linked = `(i.status in ('approved', 'paid') and ${inQuickBooks("sub_invoice", "i.id")})`;
      const where = ["i.status::text = any($1::text[])"];
      if (status === "in_quickbooks") where.push(linked);
      else if (status !== "all") where.push(`not ${linked}`);
      const job = str(a, "job");
      if (job) where.push(`i.project_id = $${params.push((await findJob(tx, job)).id)}`);
      const sub = str(a, "sub", 80);
      if (sub) where.push(`s.name ilike $${params.push(`%${sub.replace(/[%_\\]/g, "\\$&")}%`)}`);
      if (a.days != null && a.days !== "") where.push(`i.invoice_date >= $${params.push(todayLocal(-int(a, "days", 30, 1, 730)))}::date`);
      const bills = await rows(
        tx,
        `select i.id, s.name as sub, p.name as job, i.invoice_no, i.invoice_date::text as invoice_date, i.amount::float8 as amount,
                case when ${linked} then 'in_quickbooks' else i.status::text end as status,
                case when not ${linked} then i.paid_date::text end as paid_date, case when not ${linked} then i.paid_ref end as paid_ref,
                case when not ${linked} then i.waiver_status::text end as waiver_status, i.description,
                nullif(i.extra_amount, 0)::float8 as extra_work, i.extra_reason as extra_work_for
           from public.sub_invoices i join public.subs s on s.id = i.sub_id join public.projects p on p.id = i.project_id
          where ${where.join(" and ")} order by i.invoice_date desc limit ${MAX_ROWS}`,
        params,
      );
      const LABEL: Record<string, string> = { submitted: "To approve", approved: "To pay", paid: "Paid", in_quickbooks: "In QuickBooks", rejected: "Sent back" };
      return {
        count: bills.length,
        total: r2(bills.reduce((t, b) => t + Number(b.amount), 0)),
        bills: bills.map((b) => ({ ...b, status: LABEL[b.status as string] ?? b.status, id: undefined, link: link(ctx, "/bills") })),
      };
    }),
};

export const TOOLS: Tool[] = [
  getMyList, getNeedsAttention, listJobs, getJob, getSchedule, getScheduleChanges, getDailyLogs, search, getSubScorecard,
  getJobCosts, compareCosts, getBids, getSubs, getBills,
  findListItems, addToMyList, setItemDone, moveListItem,
  getTrackedEmails, trackEmail, finishEmail,
];
