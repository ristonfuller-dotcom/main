import { round2 } from "./estimate-math";
import { date as fmtDate, money, todayLocal } from "./format";
import { finishOf, stepsDone, type OwnerTask } from "./owner-schedule";
import { walkReady, type WalkItem, type Walkthrough, type WalkthroughRow } from "./owner-walkthrough";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

export type OwnerContractKind = "fixed_price" | "cost_plus" | "gmp";

export type OwnerContract = {
  id: string;
  project_id: string;
  kind: OwnerContractKind;
  amount: number;
  fee_percent: number | null;
  scope_of_work: string | null;
  exclusions: string | null;
  payment_terms: string | null;
  start_date: string | null;
  finish_date: string | null;
  special_terms: string | null;
  terms: string | null;
  sent_at: string | null;
  signed_at: string | null;
  signed_name: string | null;
  signed_how: "portal" | "paper" | null;
  signed_ip: string | null;
  company_signed_at: string | null;
  created_at: string;
};

export const KIND_LABEL: Record<OwnerContractKind, string> = {
  fixed_price: "Fixed price",
  cost_plus: "Cost plus fee",
  gmp: "Cost plus fee, not to exceed (GMP)",
};

/** What the money line on a contract is called, by contract type. */
export const AMOUNT_LABEL: Record<OwnerContractKind, string> = {
  fixed_price: "Contract price",
  cost_plus: "Estimated total (cost plus fee)",
  gmp: "Guaranteed maximum price",
};

export type PortalCO = {
  id: string; project_id: string; number: number; title: string; description: string | null; price_change: number;
  days_change: number; status: "sent" | "approved" | "declined" | "void"; sent_at: string | null; approved_at: string | null;
  approved_by_name: string | null;
  /** When the work it changes starts, and whether it already has: too late to sign then. */
  work_starts?: string | null; work_started?: boolean;
};

export type OwnerRequest = {
  id: string; project_id: string; title: string; details: string | null; created_at: string;
  status: "open" | "done"; change_order_id: string | null; staff_note: string | null; kind: "change" | "question"; answered_at: string | null;
};

export type OwnerPhoto = { id: string; created_at: string };
export type OwnerUpdate = { id: string; project_id: string; body: string; created_at: string; photos: OwnerPhoto[] };

/** A job's status in the owner's words. "Getting bids" and "Dropped" are ours, not theirs. */
export const OWNER_STATUS: Record<string, string | null> = {
  lead: "Planning",
  bidding: "Planning",
  signed: "Ready to build",
  active: "Building",
  punch_list: "Final touches",
  done: "Finished",
  lost: null,
};

export type MoneyBox = {
  original: number | null;
  approvedChanges: number;
  approvedCount: number;
  current: number | null;
  pending: number;
  pendingCount: number;
  billed: number;
  paid: number;
  balance: number;
};

/**
 * Contract money as the owner sees it. "Contract today" is the job's contract
 * price (which signing and each approved change order keep up to date); the
 * original is that minus approved changes.
 */
export function moneyBox(
  contractPrice: number | null,
  cos: Pick<PortalCO, "price_change" | "status" | "work_started">[],
  invoices: { total: number; paid: number; status: string }[],
): MoneyBox {
  const approved = cos.filter((c) => c.status === "approved");
  const pending = cos.filter(canSign);
  const approvedChanges = round2(approved.reduce((s, c) => s + Number(c.price_change), 0));
  const current = contractPrice == null ? null : round2(Number(contractPrice));
  const live = invoices.filter((i) => i.status !== "void" && i.status !== "draft");
  const billed = round2(live.reduce((s, i) => s + i.total, 0));
  const paid = round2(live.reduce((s, i) => s + i.paid, 0));
  return {
    original: current == null ? null : round2(current - approvedChanges),
    approvedChanges,
    approvedCount: approved.length,
    current,
    pending: round2(pending.reduce((s, c) => s + Number(c.price_change), 0)),
    pendingCount: pending.length,
    billed,
    paid,
    balance: round2(billed - paid),
  };
}

/** Running contract total for each change order, in number order (approved ones only move it). */
export function runningTotals(original: number | null, cos: Pick<PortalCO, "id" | "number" | "price_change" | "status">[]) {
  const out = new Map<string, { before: number | null; after: number | null }>();
  let total = original;
  for (const c of [...cos].sort((a, b) => a.number - b.number)) {
    const after = total == null ? null : round2(total + Number(c.price_change));
    out.set(c.id, { before: total, after });
    if (c.status === "approved") total = after;
  }
  return out;
}

/** Sent, and still in time to sign: the work it changes hasn't started. */
export const canSign = (c: Pick<PortalCO, "status" | "work_started">) => c.status === "sent" && !c.work_started;

export type NeedsYou = { key: string; label: string; detail: string; href: string; button: string; projectId: string };

export type OwnerJob = {
  id: string;
  name: string;
  address: string | null;
  status: string;
  contract_price: number | null;
  contract: OwnerContract | null;
  estimates: { id: string; title: string; version: number; status: string; sent_at: string | null }[];
  cos: PortalCO[];
  invoices: { id: string; number: number; invoice_date: string; due_date: string | null; status: string; total: number; paid: number; balance: number }[];
  requests: OwnerRequest[];
  /** The owner's copy of the schedule: only what staff last sent them. */
  tasks: OwnerTask[];
  updates: OwnerUpdate[];
  /** Newest shared photos, for Home. */
  photos: OwnerPhoto[];
  openSelections: number;
  selections: number;
  money: MoneyBox;
  walk: Walkthrough | null;
  steps: { done: number; total: number } | null;
  /** Last date on the schedule they were sent, else the contract's finish. */
  finish: { date: string; from: "schedule" | "contract" } | null;
  needs: NeedsYou[];
};

/** The contract's finish date, moved by the days in approved change orders. Null when the contract has none. */
export function contractFinish(finish: string | null | undefined, cos: Pick<PortalCO, "days_change" | "status">[]): string | null {
  if (!finish) return null;
  const days = cos.filter((c) => c.status === "approved").reduce((s, c) => s + Number(c.days_change || 0), 0);
  return new Date(Date.parse(`${finish}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

/**
 * Everything the signed-in owner sees, one entry per job. Row-level security keeps it to their own jobs.
 * previewProject is for staff: the same thing for one job, exactly as its owner sees it, so
 * everything the database would hide from the owner is left out here too.
 */
export async function loadOwnerJobs(supabase: DB, previewProject?: string): Promise<OwnerJob[]> {
  const only = previewProject;
  const projects = supabase.from("projects").select("id, name, address, status, contract_price, estimates(id, title, version, status, sent_at)");
  const [{ data: projData }, { data: coData }, { data: invData }, { data: selData }, { data: taskData }, { data: conData }, { data: reqData }, { data: updData }, { data: docData }, { data: walkData }, { data: walkItems }, { data: startData }] =
    await Promise.all([
      (only ? projects.eq("id", only) : projects).order("created_at", { ascending: false }),
      only
        ? supabase
            .from("change_orders")
            .select("id, project_id, number, title, description, price_change, sub_change, days_change, status, sent_at, approved_at, approved_by_name, before_task_id")
            .eq("project_id", only)
            .order("number")
        : supabase.rpc("client_change_orders"),
      supabase.from("client_invoices").select("id, project_id, number, invoice_date, due_date, status").order("number"),
      supabase.from("selections").select("project_id, status"),
      supabase.rpc("owner_schedule_view", only ? { p_project: only } : {}),
      supabase.from("owner_contracts").select("*").not("sent_at", "is", null),
      supabase.from("owner_requests").select("*").order("created_at", { ascending: false }),
      supabase.from("owner_updates").select("id, project_id, body, created_at").order("created_at", { ascending: false }),
      supabase
        .from("documents")
        .select("id, project_id, content_type, created_at, owner_update_id")
        .eq("shared_with_client", true)
        .order("created_at", { ascending: false }),
      supabase.from("owner_walkthroughs").select("project_id, walk_on, ready_at, signed_at, signed_name, signed_items"),
      supabase.rpc("owner_walkthrough_view", only ? { p_project: only } : {}),
      // Owners get these dates from client_change_orders().
      only ? supabase.from("schedule_tasks").select("id, start_date, status").eq("project_id", only) : Promise.resolve({ data: [] }),
    ]);
  const invs = (invData ?? []) as { id: string; project_id: string; number: number; invoice_date: string; due_date: string | null; status: string }[];
  const invIds = invs.map((i) => i.id);
  const [{ data: lines }, { data: pays }] = invIds.length
    ? await Promise.all([
        supabase.from("client_invoice_lines").select("invoice_id, amount").in("invoice_id", invIds),
        supabase.from("client_payments").select("invoice_id, amount").in("invoice_id", invIds),
      ])
    : [{ data: [] }, { data: [] }];
  const sum = (rows: { invoice_id: string; amount: number }[] | null, id: string) =>
    round2((rows ?? []).filter((r) => r.invoice_id === id).reduce((s, r) => s + Number(r.amount), 0));
  // The same rules as client_change_orders(), which staff can't use for the preview.
  const cos = ((coData as (PortalCO & { sub_change?: number })[] | null) ?? []).filter(
    (c) =>
      (c.status as string) !== "draft" &&
      (c.status === "sent" || c.status === "approved" || c.sent_at) &&
      !(Number(c.price_change) === 0 && Number(c.sub_change ?? 0) !== 0 && !c.sent_at),
  );
  const starts = new Map(((startData ?? []) as { id: string; start_date: string | null; status: string }[]).map((t) => [t.id, t]));
  if (only) for (const c of cos as (PortalCO & { before_task_id?: string | null })[]) {
    const t = c.before_task_id ? starts.get(c.before_task_id) : undefined;
    const sent = ((taskData ?? []) as OwnerTask[]).find((x) => x.id === t?.id);
    c.work_starts = sent ? sent.start_date : (t?.start_date ?? null);
    c.work_started = !!t && t.status !== "not_started";
  }
  const sels = (selData ?? []) as { project_id: string; status: string }[];
  const tasks = (taskData ?? []) as OwnerTask[];
  const updates = (updData ?? []) as Omit<OwnerUpdate, "photos">[];
  const photos = ((docData ?? []) as (OwnerPhoto & { project_id: string; content_type: string; owner_update_id: string | null })[]).filter((d) =>
    d.content_type.startsWith("image/"),
  );
  const contracts = (conData ?? []) as OwnerContract[];
  const reqs = (reqData ?? []) as OwnerRequest[];

  const today = todayLocal();
  return ((projData ?? []) as (Pick<OwnerJob, "id" | "name" | "address" | "status" | "contract_price" | "estimates">)[]).map((p) => {
    const myCos = cos.filter((c) => c.project_id === p.id);
    const myInvs = invs
      .filter((i) => i.project_id === p.id && i.status !== "draft")
      .map((i) => {
        const total = sum(lines as never, i.id);
        const paid = sum(pays as never, i.id);
        return { ...i, total, paid, balance: round2(total - paid) };
      });
    const myTasks = tasks.filter((t) => t.project_id === p.id);
    const contract = contracts.find((c) => c.project_id === p.id) ?? null;
    const mySels = sels.filter((s) => s.project_id === p.id);
    const openSelections = mySels.filter((s) => s.status === "open").length;
    const estimates = (p.estimates ?? []).filter((e) => e.status !== "draft");
    // With work still waiting for dates, the last date on the schedule isn't the finish.
    const schedFinish = myTasks.some((t) => t.state !== "done" && !t.end_date) ? null : finishOf(myTasks);
    const conFinish = contractFinish(contract?.finish_date, myCos);

    const row = ((walkData ?? []) as WalkthroughRow[]).find((w) => w.project_id === p.id);
    const walk: Walkthrough | null = row
      ? { ...row, items: ((walkItems ?? []) as (WalkItem & { project_id: string })[]).filter((t) => t.project_id === p.id) }
      : null;

    const needs: NeedsYou[] = [];
    if (contract && contract.sent_at && !contract.signed_at) {
      needs.push({ key: `c-${contract.id}`, projectId: p.id, label: "Your contract is ready to sign", detail: `${KIND_LABEL[contract.kind]}${contract.amount > 0 ? `, ${fmt(contract.amount)}` : ""}`, href: `/portal/contract/${contract.id}`, button: "Read and sign" });
    }
    for (const e of estimates) {
      if (e.status === "sent" || e.status === "viewed") {
        needs.push({ key: `e-${e.id}`, projectId: p.id, label: `Proposal: ${e.title}`, detail: "Ready for your signature", href: `/portal/estimates/${e.id}`, button: "Review and sign" });
      }
    }
    for (const c of myCos.filter(canSign)) {
      const days = c.days_change ? `, ${c.days_change > 0 ? "+" : ""}${c.days_change} days` : "";
      needs.push({ key: `co-${c.id}`, projectId: p.id, label: `Change order #${c.number}: ${c.title}`, detail: `${c.price_change >= 0 ? "+" : ""}${fmt(c.price_change)}${days}. Sign before the work starts${c.work_starts && c.work_starts >= today ? ` on ${shortDate(c.work_starts)}` : ""}.`, href: `/portal/change-orders/${c.id}`, button: "Review and sign" });
    }
    for (const i of myInvs.filter((i) => i.status === "sent" && i.balance > 0)) {
      needs.push({ key: `i-${i.id}`, projectId: p.id, label: `Invoice #${i.number}`, detail: `${fmt(i.balance)} due${i.due_date ? ` ${shortDate(i.due_date)}` : ""}`, href: `/portal/invoices/${i.id}`, button: "View invoice" });
    }
    if (walk && walkReady(walk)) {
      needs.push({ key: `w-${p.id}`, projectId: p.id, label: "Your walk-through list is finished", detail: "Look it over and sign off", href: "/portal/walk-through", button: "Check the list" });
    }
    if (openSelections) {
      needs.push({ key: `s-${p.id}`, projectId: p.id, label: `${openSelections} selection${openSelections === 1 ? "" : "s"} to pick`, detail: "Finishes and fixtures", href: `/portal/selections/${p.id}`, button: "Pick" });
    }

    return {
      ...p,
      estimates,
      contract,
      cos: myCos,
      invoices: myInvs,
      requests: reqs.filter((r) => r.project_id === p.id),
      tasks: myTasks,
      openSelections,
      selections: mySels.length,
      walk,
      money: moneyBox(p.contract_price, myCos, myInvs),
      updates: updates
        .filter((u) => u.project_id === p.id)
        .map((u) => ({ ...u, photos: photos.filter((d) => d.owner_update_id === u.id).map(({ id, created_at }) => ({ id, created_at })) })),
      photos: photos.filter((d) => d.project_id === p.id).map(({ id, created_at }) => ({ id, created_at })),
      steps: stepsDone(myTasks),
      finish: schedFinish ? { date: schedFinish, from: "schedule" } : conFinish ? { date: conFinish, from: "contract" } : null,
      needs,
    };
  });
}

const fmt = (n: number) => money(n);
const shortDate = (d: string) => fmtDate(d);
