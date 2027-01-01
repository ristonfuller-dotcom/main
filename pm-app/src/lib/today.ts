// What the Today page shows, as plain functions over rows, so the page and the
// Claude connector (src/app/mcp) always agree on "My list" and "Needs you".
import { date, money } from "./format";
import { endingSoon, type WarrantyJob } from "./warranty";

type R = Record<string, unknown>;

export type Need = { text: string; href: string; tone?: "bad" };

export type ListTodo = { title: string; planned_for: string | null; due_date: string | null; assigned_sub_id: string | null; done_at?: string | null };

/** The day an item sits on: the day it was planned for, else its due date. */
export const dueBy = (t: ListTodo) => t.planned_for ?? t.due_date;

/**
 * Split open to-dos into My list (today and anything carried over), upcoming
 * and someday. Items assigned to a sub are theirs, not yours.
 */
export function myList<T extends ListTodo>(open: T[], today: string) {
  const mine = open.filter((t) => !t.assigned_sub_id && !t.done_at);
  const byDay = (a: T, b: T) => dueBy(a)!.localeCompare(dueBy(b)!);
  const list = mine.filter((t) => dueBy(t) && dueBy(t)! <= today).sort(byDay);
  return {
    list,
    carried: list.filter((t) => dueBy(t)! < today),
    upcoming: mine.filter((t) => dueBy(t) && dueBy(t)! > today).sort(byDay),
    someday: mine.filter((t) => !dueBy(t)),
  };
}

/**
 * The jobs Today shows. Ready to build, Building and Punch list always. A job
 * still marked Planning or Getting bids shows too once a contract has gone out
 * or money is spent, because nothing moves an in-house job's status by itself.
 */
export function jobsOnToday<T extends { id: string; status: string }>(jobs: T[], moving: Set<string>): T[] {
  return jobs.filter((j) => ["signed", "active", "punch_list"].includes(j.status) || (["lead", "bidding"].includes(j.status) && moving.has(j.id)));
}

/** Late schedule tasks as one line per job, so eight late tasks aren't eight lines. */
export function lateTaskNeeds(late: { project_id: string; name: string; end_date: string }[], jobName: Map<string, string>): Need[] {
  const byJob = new Map<string, typeof late>();
  for (const t of late) byJob.set(t.project_id, [...(byJob.get(t.project_id) ?? []), t]);
  return [...byJob].map(([id, ts]) => {
    const job = jobName.get(id) ?? "A job";
    const text = ts.length === 1 ? `${job}: ${ts[0].name} is late, was due ${date(ts[0].end_date)}` : `${job}: ${ts.length} schedule tasks are late`;
    return { text, href: `/projects/${id}/schedule`, tone: "bad" as const };
  });
}

export type NeedsInput = {
  today: string;
  in3: string;
  in30: string;
  clientsOn: boolean;
  jobName: Map<string, string>;
  subName: Map<string, string>;
  subsLate: { project_id: string | null; kind?: string }[];
  /** Jobs with the dates of the subs' one-year warranty. */
  warranties?: WarrantyJob[];
  subInvoices?: R[] | null;
  /** Extra work subs asked about before billing it, not answered yet. */
  extraAsks?: R[] | null;
  /** Approved bills that can't be paid yet (waiver, paperwork or contract missing). Unknown = all ready. */
  notReadyToPay?: Set<string>;
  /** Jobs missing the owner or address their lien waivers need. */
  waiverDetails?: string[];
  selections?: R[] | null;
  scopes?: R[] | null;
  bids?: R[] | null;
  contracts?: R[] | null;
  changeOrders?: R[] | null;
  clientInvoices?: R[] | null;
  /** Open questions and change asks from building owners. */
  ownerRequests?: R[] | null;
  draws?: R[] | null;
  subs?: R[] | null;
};

/** Things waiting on you, built from the jobs themselves. */
export function needsAttention(i: NeedsInput): Need[] {
  const { today, in3, in30, jobName, subName, subsLate } = i;
  const needs: Need[] = [];
  const invs = (i.subInvoices ?? []) as R[];
  const toApprove = invs.filter((v) => v.status === "submitted");
  const toPay = invs.filter((v) => v.status === "approved");
  if (toApprove.length) needs.push({ text: `${toApprove.length} sub invoice${toApprove.length > 1 ? "s" : ""} to approve (${money(toApprove.reduce((s, v) => s + Number(v.amount), 0))})`, href: "/bills#approve" });
  if (i.waiverDetails?.length) needs.push({ text: `Lien waivers for ${i.waiverDetails.join(" and ")} need the property owner and address before the sub can sign`, href: "/bills#waiver-details" });
  const asks = (i.extraAsks ?? []) as R[];
  if (asks.length) needs.push({ text: `${asks.length} sub${asks.length > 1 ? " requests" : " request"} for extra work to answer (${money(asks.reduce((s, v) => s + Number(v.amount), 0))})`, href: "/bills#extra" });
  const held = toPay.filter((v) => i.notReadyToPay?.has(v.id as string));
  const ready = toPay.filter((v) => !held.includes(v));
  const sum = (l: R[]) => money(l.reduce((s, v) => s + Number(v.amount), 0));
  if (ready.length) needs.push({ text: `${ready.length} approved invoice${ready.length > 1 ? "s" : ""} to pay (${sum(ready)})`, href: "/bills#pay" });
  if (held.length) needs.push({ text: `${held.length} approved invoice${held.length > 1 ? "s" : ""} (${sum(held)}) can't be paid yet: waiting on the sub (lien waiver, paperwork or contract)`, href: "/bills#pay" });
  for (const s of i.clientsOn ? ((i.selections ?? []) as R[]) : []) {
    if (s.status === "chosen") needs.push({ text: `Approve the client's pick: ${s.item} (${jobName.get(s.project_id as string)})`, href: `/projects/${s.project_id}/selections` });
    else if (s.due_date && (s.due_date as string) <= in3) needs.push({ text: `Client still needs to pick ${s.item}, due ${date(s.due_date as string)} (${jobName.get(s.project_id as string)})`, href: `/projects/${s.project_id}/selections`, tone: (s.due_date as string) < today ? "bad" : undefined });
  }
  const bidCount = new Map<string, number>();
  for (const b of (i.bids ?? []) as R[]) bidCount.set(b.scope_id as string, (bidCount.get(b.scope_id as string) ?? 0) + 1);
  for (const s of (i.scopes ?? []) as R[]) {
    const n = bidCount.get(s.id as string) ?? 0;
    if (n && (!s.bid_due || (s.bid_due as string) <= today)) needs.push({ text: `${n} bid${n > 1 ? "s" : ""} in for ${s.title}. Pick one (${jobName.get(s.project_id as string)})`, href: `/projects/${s.project_id}/scopes/${s.id}` });
  }
  for (const c of (i.contracts ?? []) as R[]) {
    if (!c.sent_at) needs.push({ text: `Contract for ${subName.get(c.sub_id as string) ?? "a sub"} (${c.title}) not sent yet. Fill in scope and dates, then send (${jobName.get(c.project_id as string)})`, href: `/projects/${c.project_id}/contracts/${c.id}` });
  }
  for (const r of i.clientsOn ? ((i.ownerRequests ?? []) as R[]) : []) {
    needs.push({ text: `The owner ${r.kind === "question" ? "asked" : "wants a change"}: ${r.title} (${jobName.get(r.project_id as string)})`, href: `/projects/${r.project_id}/owner#requests` });
  }
  const weekAgo = Date.now() - 7 * 86400000;
  for (const c of i.clientsOn ? ((i.changeOrders ?? []) as R[]) : []) {
    if (c.sent_at && Date.parse(c.sent_at as string) < weekAgo) needs.push({ text: `Follow up: change order #${c.number} ${c.title} sent ${date(c.sent_at as string)}, not approved yet (${jobName.get(c.project_id as string)})`, href: `/projects/${c.project_id}/change-orders/${c.id}` });
  }
  for (const v of i.clientsOn ? ((i.clientInvoices ?? []) as R[]) : []) {
    if (v.due_date && (v.due_date as string) < today) needs.push({ text: `Invoice #${v.number} was due ${date(v.due_date as string)} (${jobName.get(v.project_id as string)})`, href: `/projects/${v.project_id}/invoices/${v.id}`, tone: "bad" });
  }
  for (const d of (i.draws ?? []) as R[]) {
    if (d.submitted_at && Date.parse(d.submitted_at as string) < Date.now() - 10 * 86400000) needs.push({ text: `Draw ${d.number} sent ${date(d.submitted_at as string)}, not funded yet (${jobName.get(d.project_id as string)})`, href: `/projects/${d.project_id}/draws/${d.id}` });
  }
  const workingSubs = new Set(((i.contracts ?? []) as R[]).map((c) => c.sub_id as string));
  for (const s of (i.subs ?? []) as R[]) {
    if (!workingSubs.has(s.id as string)) continue;
    const exp = s.insurance_expires as string | null;
    if (exp && exp <= in30) needs.push({ text: `${s.name}: insurance ${exp < today ? "expired" : "expires"} ${date(exp)}`, href: `/subs/${s.id}`, tone: exp < today ? "bad" : undefined });
    else if (!exp) needs.push({ text: `${s.name}: no insurance certificate on file`, href: `/subs/${s.id}` });
    const wc = s.workers_comp_expires as string | null;
    if (!s.workers_comp_exempt && wc && wc <= in30) needs.push({ text: `${s.name}: workers comp ${wc < today ? "expired" : "expires"} ${date(wc)}`, href: `/subs/${s.id}`, tone: wc < today ? "bad" : undefined });
    if (!s.w9_received) needs.push({ text: `${s.name}: no W-9 on file`, href: `/subs/${s.id}` });
  }
  const lateRepairs = subsLate.filter((t) => t.kind === "warranty");
  const latePunch = subsLate.filter((t) => t.kind !== "warranty");
  if (latePunch.length) needs.push({ text: `${latePunch.length} punch item${latePunch.length > 1 ? "s" : ""} past due with subs`, href: `/projects/${latePunch[0].project_id}/todos` });
  if (lateRepairs.length) needs.push({ text: `${lateRepairs.length} warranty repair${lateRepairs.length > 1 ? "s" : ""} past due with subs`, href: `/projects/${lateRepairs[0].project_id}/warranty` });
  // While the subs still owe the fixes: one line per building, for its last 30 days.
  for (const w of endingSoon(i.warranties ?? [], today, in30)) {
    needs.push({ text: `${w.name}: the subs' one-year warranty ends ${date(w.ends)}. Walk the building and list what they should fix`, href: `/projects/${w.id}/warranty` });
  }
  return needs;
}
