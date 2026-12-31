import "server-only";
import { cache } from "react";
import { requireSub } from "./auth";
import { createClient } from "./supabase/server";
import { paperworkStatus } from "./sub-paperwork";
import { todayLocal } from "./format";
import { ledger, needsSignature, waiversToSign, type ExtraRequest, type SubInvoice, type Subcontract } from "./subs";
import type { SubPaySetup } from "./ach";
import { ASK_DAYS, answerState, needsAnswer, type DateAnswer } from "./task-answers";

export type PortalScope = { id: string; project_id: string; title: string; bid_due: string | null; status: string };
export type PortalBid = { scope_id: string; amount: number; status: string };
export type PortalTask = { id: string; project_id: string; sub_id: string | null; name: string; start_date: string | null; end_date: string | null; status: string; percent_complete: number };
export type PortalTodo = { id: string; project_id: string; kind: string; title: string; location: string | null; due_date: string | null };

/**
 * Everything one sub's portal pages show, read once per request. Row-level
 * security limits every query to the signed-in sub's own rows.
 */
export const loadPortal = cache(async () => {
  const me = await requireSub();
  const supabase = await createClient();
  const [{ data: sub }, paper, { data: scopes }, { data: bids }, { data: invites }, { data: contracts }, { data: invoices }, { data: jobs }, { data: tasks }, { data: todos }, { data: asks }, { data: askFiles }, { data: answers }] =
    await Promise.all([
      supabase.from("subs").select("name, email, pay_method, pay_email, ach_status").eq("id", me.sub_id).maybeSingle(),
      paperworkStatus(supabase, me.sub_id),
      supabase.from("scopes").select("id, project_id, title, bid_due, status").order("bid_due"),
      supabase.from("sub_bids").select("scope_id, amount, status"),
      supabase.from("scope_invites").select("scope_id, response"),
      supabase.from("subcontracts").select("*").order("created_at"),
      supabase.from("sub_invoices").select("*").order("invoice_date", { ascending: false }),
      supabase.rpc("sub_projects"),
      supabase.from("schedule_tasks").select("id, project_id, sub_id, name, start_date, end_date, status, percent_complete").neq("status", "done").order("start_date"),
      supabase.from("todos").select("id, project_id, kind, title, location, due_date, done_at").is("done_at", null).order("due_date"),
      supabase.from("sub_extra_requests").select("*").neq("status", "withdrawn").order("created_at", { ascending: false }),
      supabase.from("documents").select("id, file_name, extra_request_id").not("extra_request_id", "is", null),
      supabase.from("task_date_answers").select("task_id, sub_id, start_date, end_date, can_make_it, note, by_office"),
    ]);
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const jobName = new Map(((jobs as { id: string; name: string }[] | null) ?? []).map((j) => [j.id, j.name]));
  const myBid = new Map(((bids ?? []) as PortalBid[]).map((b) => [b.scope_id, b]));
  const response = new Map(((invites ?? []) as { scope_id: string; response: string | null }[]).map((i) => [i.scope_id, i.response]));
  const allScopes = (scopes ?? []) as PortalScope[];
  // Packages still taking bids, or ones this sub bid on.
  const openScopes = allScopes.filter((s) => s.status === "bidding" || myBid.has(s.id));
  // Still waiting on a price from this sub (and they didn't say "not this time").
  const toBid = allScopes.filter((s) => s.status === "bidding" && !myBid.has(s.id) && response.get(s.id) !== "wont_bid");
  const invOf = (c: Subcontract) => inv.filter((i) => i.subcontract_id === c.id);
  const toSign = cs.filter(needsSignature);
  // Every signed contract, the ones with money left first: a used-up one can still be billed for extra work.
  const signed = cs
    .filter((c) => !needsSignature(c))
    .map((c) => ({ c, left: ledger([c], invOf(c)).remaining }))
    .sort((a, b) => Number(b.left > 0) - Number(a.left > 0));
  const billable = signed.filter((x) => x.left > 0);
  const waivers = waiversToSign(inv);
  // Bills sent back that the sub hasn't replaced yet (a newer bill on the same contract counts).
  const rejected = inv.filter(
    (i) => i.status === "rejected" && !inv.some((n) => n.subcontract_id === i.subcontract_id && n.status !== "rejected" && n.created_at > i.created_at),
  );
  const contractTitle = new Map(cs.map((c) => [c.id, `${jobName.get(c.project_id) ?? ""}: ${c.title}`]));
  // Their upcoming work, each with where its dates stand (said yes, can't, moved since, no answer yet).
  const today = todayLocal();
  const answerOf = new Map(((answers ?? []) as DateAnswer[]).map((a) => [a.task_id, a]));
  const dates = ((tasks ?? []) as PortalTask[]).flatMap((task) => {
    const answer = answerOf.get(task.id) ?? null;
    const state = answerState(task, answer, today);
    return state ? [{ task, answer, state }] : [];
  });
  return {
    me,
    supabase,
    subName: (sub?.name as string) || "Sub portal",
    /** How they get paid: check, or direct deposit set up in QuickBooks. */
    pay: {
      pay_method: (sub?.pay_method as SubPaySetup["pay_method"]) ?? null,
      ach_status: ((sub?.ach_status as SubPaySetup["ach_status"]) ?? "none") as SubPaySetup["ach_status"],
      pay_email: (sub?.pay_email as string | null) ?? null,
      email: (sub?.email as string | null) ?? null,
    },
    paper,
    today,
    dates,
    /** Starting soon with no answer for its dates: Home asks about these. */
    toConfirm: dates.filter((d) => needsAnswer(d.state) && daysUntil(d.task.start_date!, today) <= ASK_DAYS),
    jobName,
    contractTitle,
    myBid,
    response,
    openScopes,
    toBid,
    contracts: cs,
    invoices: inv,
    invOf,
    toSign,
    billable,
    signed,
    /** Extra work they asked about before billing it. */
    asks: (asks ?? []) as ExtraRequest[],
    askFiles: (askFiles ?? []) as { id: string; file_name: string; extra_request_id: string }[],
    waivers,
    rejected,
    totals: ledger(cs, inv),
    tasks: (tasks ?? []) as PortalTask[],
    todos: (todos ?? []) as PortalTodo[],
  };
});

/** Days from today to a date (negative = past). */
export function daysUntil(d: string, today: string): number {
  return Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** "today", "tomorrow", "in 5 days", "2 days late". */
export function whenText(d: string, today: string): string {
  const n = daysUntil(d, today);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n > 1) return `in ${n} days`;
  return n === -1 ? "1 day late" : `${-n} days late`;
}
