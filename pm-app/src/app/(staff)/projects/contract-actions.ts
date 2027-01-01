"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { pendingExtra } from "@/lib/subs";
import { requireStaff } from "@/lib/auth";
import { readSplit, splitRows } from "@/lib/bill-split";
import { bool, num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { waiverJobMissing } from "@/lib/waivers";
import { emailChangeToAgree, emailContractChanged, emailContractSent, emailWaiversReady } from "@/lib/sub-emails";
import { NEEDS_OUR_SIGNATURE, ourSignature } from "@/lib/signature";
import { requestOrigin } from "@/lib/origin";

type DB = Awaited<ReturnType<typeof createClient>>;

const fail = (path: string, error: string): never => {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(error)}`);
};

/** The parts of the contract Riston fills in. */
function contractFields(fd: FormData) {
  const start = text(fd, "start_date");
  const finish = text(fd, "finish_date");
  return {
    title: text(fd, "title"),
    amount: num(fd, "amount", NaN),
    scope_of_work: text(fd, "scope_of_work"),
    start_date: start,
    finish_date: finish,
    special_terms: text(fd, "special_terms"),
    terms: text(fd, "terms"),
  };
}

function check(f: ReturnType<typeof contractFields>): string | null {
  if (!f.title) return "Name the work (for example Framing).";
  if (!(f.amount > 0)) return "Enter the contract amount.";
  if (f.start_date && f.finish_date && f.finish_date < f.start_date) return "The finish date is before the start date.";
  return null;
}

/**
 * Saves the property owner and address typed on a contract form, and says what
 * the job still needs before its first contract goes out. Null = ready to send.
 */
async function propertyReady(supabase: DB, projectId: string, fd: FormData): Promise<string | null> {
  const columns = "property_owner, address, legal_description";
  const { data: job } = await supabase.from("projects").select(columns).eq("id", projectId).maybeSingle();
  if (!job) return "Job not found.";
  const before = waiverJobMissing(job);
  if (!before.length) return null;
  // Only what was asked for and typed: this never changes what's already on the job.
  const typed = Object.fromEntries(
    columns.split(", ").map((k) => [k, job[k as keyof typeof job] ? null : text(fd, k)]).filter(([, v]) => v),
  );
  if (Object.keys(typed).length) {
    const { error } = await supabase.from("projects").update(typed).eq("id", projectId);
    if (error) return error.message;
  }
  const missing = waiverJobMissing({ ...job, ...typed });
  if (missing.length) return `Before the first contract goes out, fill in the ${missing.join(" and the ")}. You enter it once per job.`;
  await emailWaiversReady(projectId, await requestOrigin()); // For a job that was already being billed.
  return null;
}

/** Put the contract dates on the job schedule: update this sub's task with the same name, or add one. */
async function syncSchedule(supabase: DB, projectId: string, subId: string, title: string, start: string | null, finish: string | null) {
  if (!start) return;
  const end = finish ?? start;
  const { data: theirs } = await supabase.from("schedule_tasks").select("id, name").eq("project_id", projectId).eq("sub_id", subId);
  const existing = (theirs ?? []).find((t) => (t.name as string).trim().toLowerCase() === title.trim().toLowerCase());
  if (existing) {
    await supabase.from("schedule_tasks").update({ start_date: start, end_date: end }).eq("id", existing.id as string);
  } else {
    const { data: last } = await supabase.from("schedule_tasks").select("sort").eq("project_id", projectId).order("sort", { ascending: false }).limit(1).maybeSingle();
    await supabase.from("schedule_tasks").insert({ project_id: projectId, sub_id: subId, name: title, start_date: start, end_date: end, sort: Number(last?.sort ?? 0) + 1 });
  }
}

/** A new subcontract typed in by hand (no bidding). Starts as a draft unless "send" was pressed. */
export async function createContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const back = `/projects/${projectId}/contracts/new`;
  const subId = text(fd, "sub_id");
  const f = contractFields(fd);
  if (!subId) fail(back, "Pick the sub.");
  const bad = check(f);
  if (bad) fail(back, bad);
  const lineId = text(fd, "budget_line_id");
  const send = text(fd, "send") === "1";
  const ours = send ? await ourSignature(fd) : null;
  if (send && !ours) fail(back, NEEDS_OUR_SIGNATURE);
  const supabase = await createClient();
  const property = await propertyReady(supabase, projectId, fd);
  if (send && property) fail(back, property);
  const { terms, ...rest } = f;
  const { data: row, error } = await supabase
    .from("subcontracts")
    .insert({ project_id: projectId, sub_id: subId, budget_line_id: lineId, ...rest, ...(terms ? { terms } : {}), ...ours, sent_at: send ? new Date().toISOString() : null })
    .select("id")
    .single();
  if (error || !row) fail(back, error?.message ?? "Couldn't save the contract.");
  if (lineId) {
    const { data: line } = await supabase.from("budget_lines").select("committed_cost").eq("id", lineId).maybeSingle();
    await supabase.from("budget_lines").update({ committed_cost: Number(line?.committed_cost ?? 0) + f.amount }).eq("id", lineId);
  }
  if (bool(fd, "add_to_schedule")) await syncSchedule(supabase, projectId, subId!, f.title!, f.start_date, f.finish_date);
  if (send) await emailContractSent(row!.id as string, await requestOrigin());
  revalidatePath(`/projects/${projectId}/scopes`);
  redirect(
    `/projects/${projectId}/contracts/${row!.id}?ok=${encodeURIComponent(send ? "Sent. The sub can read and sign it in their portal." : "Saved as a draft. The sub can't see it until you send it.")}`,
  );
}

/** Change a contract that isn't signed yet. "send" also sends it. */
export async function saveContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "contract_id")!;
  const back = `/projects/${projectId}/contracts/${id}`;
  const f = contractFields(fd);
  const bad = check(f);
  if (bad) fail(`${back}?edit=1`, bad);
  const send = text(fd, "send") === "1";
  const supabase = await createClient();
  const { terms, ...rest } = f; // blank terms keep the ones already on the contract
  const { data: before } = await supabase.from("subcontracts").select("amount, budget_line_id, sub_id, signed_at, sent_at").eq("id", id).maybeSingle();
  if (!before) fail(back, "Contract not found.");
  if (before!.signed_at) fail(back, "This contract is signed, so its wording is locked. Use a change order for changes.");
  // Sending signs it for us, and so does changing one the sub already has.
  const out = send || !!before!.sent_at;
  const ours = out ? await ourSignature(fd) : null;
  if (out && !ours) fail(`${back}?edit=1`, NEEDS_OUR_SIGNATURE);
  const property = await propertyReady(supabase, projectId, fd);
  if (send && property) fail(`${back}?edit=1`, property);
  const { error } = await supabase
    .from("subcontracts")
    .update({ ...rest, ...(terms ? { terms } : {}), ...ours, ...(send && !before!.sent_at ? { sent_at: new Date().toISOString() } : {}) })
    .eq("id", id);
  if (error) fail(`${back}?edit=1`, error.message);
  const delta = f.amount - Number(before!.amount);
  if (delta !== 0 && before!.budget_line_id) {
    const { data: line } = await supabase.from("budget_lines").select("committed_cost").eq("id", before!.budget_line_id as string).maybeSingle();
    await supabase.from("budget_lines").update({ committed_cost: Number(line?.committed_cost ?? 0) + delta }).eq("id", before!.budget_line_id as string);
  }
  if (bool(fd, "add_to_schedule")) await syncSchedule(supabase, projectId, before!.sub_id as string, f.title!, f.start_date, f.finish_date);
  if (before!.sent_at) await emailContractChanged(id, await requestOrigin());
  else if (send) await emailContractSent(id, await requestOrigin());
  revalidatePath(back);
  revalidatePath(`/projects/${projectId}/scopes`);
  const msg = before!.sent_at
    ? "Saved and signed for the company. The sub was told to read the new version."
    : send ? "Sent. The sub can read and sign it in their portal." : "Saved.";
  redirect(`${back}?ok=${encodeURIComponent(msg)}`);
}

/** Send a draft as it is. */
export async function sendContract(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "contract_id")!;
  const back = `/projects/${projectId}/contracts/${id}`;
  const ours = await ourSignature(fd);
  if (!ours) fail(back, NEEDS_OUR_SIGNATURE);
  const supabase = await createClient();
  const property = await propertyReady(supabase, projectId, fd);
  if (property) fail(back, property);
  const { error } = await supabase.from("subcontracts").update({ ...ours, sent_at: new Date().toISOString() }).eq("id", id).is("sent_at", null);
  if (error) fail(back, error.message);
  await emailContractSent(id, await requestOrigin());
  revalidatePath(back);
  redirect(`${back}?ok=${encodeURIComponent("Sent. The sub can read and sign it in their portal.")}`);
}

/** Our signature on a contract that went out without one. */
export async function signForCompany(fd: FormData) {
  await requireStaff();
  const id = text(fd, "contract_id")!;
  const back = `/projects/${text(fd, "project_id")!}/contracts/${id}`;
  const ours = await ourSignature(fd);
  if (!ours) fail(back, "Type your name and title to sign for the company.");
  const supabase = await createClient();
  const { error } = await supabase.from("subcontracts").update(ours!).eq("id", id).is("company_signed_at", null);
  if (error) fail(back, error.message);
  revalidatePath(back);
  redirect(`${back}?ok=${encodeURIComponent("Signed for the company.")}`);
}

/**
 * A change order on a sub's contract (extra work or a credit). On a signed
 * contract the sub has to agree first; nothing moves until they do. Before
 * that it's approved right away: the contract amount, the job's committed cost
 * and the budget line all move by the same amount.
 */
export async function addSubChangeOrder(fd: FormData) {
  const me = await requireStaff();
  const projectId = text(fd, "project_id")!;
  const contractId = text(fd, "contract_id")!;
  const path = `/projects/${projectId}/contracts/${contractId}`;
  const coFail = (error: string): never => redirect(`${path}?error=${encodeURIComponent(error)}#change-orders`);
  const title = text(fd, "title");
  const amount = Math.round(num(fd, "amount", NaN) * 100) / 100;
  if (!title) coFail("Say what the change is for (for example Extra hose bibs).");
  if (!Number.isFinite(amount) || amount === 0) coFail("Enter the amount. Use a minus sign for a credit, like -500.");
  const supabase = await createClient();
  const { data: c } = await supabase
    .from("subcontracts")
    .select("id, project_id, amount, budget_line_id, sent_at, signed_at")
    .eq("id", contractId)
    .maybeSingle();
  if (!c || c.project_id !== projectId) coFail("Contract not found.");
  if (c!.signed_at) {
    const { error: askError } = await supabase.rpc("ask_sub_change", { p_subcontract_id: contractId, p_title: title, p_note: text(fd, "note"), p_amount: amount });
    if (askError) coFail(askError.message);
    await emailChangeToAgree(contractId, { title: title!, amount }, await requestOrigin());
    revalidatePath(path);
    redirect(`${path}?ok=${encodeURIComponent("Sent to the sub. It counts once they agree.")}#change-orders`);
  }
  if (Number(c!.amount) + amount <= 0) coFail("That credit is more than the whole contract.");
  if (amount < 0) {
    const { data: bills } = await supabase.from("sub_invoices").select("amount, status, is_retainage_release, extra_amount").eq("subcontract_id", contractId);
    const billed = (bills ?? []).filter((b) => b.status !== "rejected" && !b.is_retainage_release).reduce((s, b) => s + Number(b.amount) - pendingExtra(b as { status: string; extra_amount: number }), 0);
    if (Number(c!.amount) + amount < billed - 0.005) {
      coFail(`The sub has already billed $${billed.toLocaleString("en-US", { minimumFractionDigits: 2 })}, so the contract can't go below that.`);
    }
  }
  const { data: co, error } = await supabase
    .from("change_orders")
    .insert({
      project_id: projectId,
      title,
      description: text(fd, "note"),
      subcontract_id: contractId,
      sub_change: amount,
      // The budget follows the sub's price when the contract has a budget line.
      cost_change: c!.budget_line_id ? amount : 0,
      budget_line_id: c!.budget_line_id,
    })
    .select("id")
    .single();
  if (error || !co) coFail(error?.message ?? "Could not save the change order.");
  const { error: approveError } = await supabase.rpc("approve_change_order", {
    p_id: co!.id,
    p_name: `${me.full_name || me.email} (sub change order)`,
  });
  if (approveError) coFail(approveError.message);
  revalidatePath(path);
  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/budget`);
  redirect(`${path}?ok=${encodeURIComponent("Change order added. The contract is now updated.")}#change-orders`);
}

/** A change waiting on the sub: they agreed by text or on paper (type who), or take it back. */
export async function closeSubChange(fd: FormData) {
  await requireStaff();
  const path = `/projects/${text(fd, "project_id")!}/contracts/${text(fd, "contract_id")!}`;
  const agreed = text(fd, "outcome") === "agreed";
  const name = text(fd, "agreed_name");
  if (agreed && !name) redirect(`${path}?error=${encodeURIComponent("Type who agreed for the sub.")}#change-orders`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("close_sub_change", { p_id: text(fd, "change_id"), p_agreed_name: agreed ? name : null });
  revalidatePath(path);
  redirect(`${path}?${error ? `error=${encodeURIComponent(error.message)}` : `ok=${encodeURIComponent(agreed ? "Change order added. The contract is now updated." : "Taken back. Nothing changed on the contract.")}`}#change-orders`);
}

/** A contract that covers several trades: each one's price, once, so its bills arrive split. All rows blank takes it off. */
export async function saveTradePrices(fd: FormData) {
  await requireStaff();
  const id = text(fd, "contract_id")!;
  const back = `/projects/${text(fd, "project_id")!}/contracts/${id}`;
  const supabase = await createClient();
  const { data: c, error: missing } = await supabase.from("subcontracts").select("amount").eq("id", id).maybeSingle();
  if (missing || !c) return fail(back, missing?.message ?? "Contract not found");
  const read = readSplit(Number(c.amount), splitRows(fd), "contract");
  if ("error" in read) return fail(back, read.error);
  const { error } = await supabase.rpc("set_contract_trade_prices", { p_subcontract_id: id, p_prices: read.parts });
  if (error) return fail(back, error.message);
  revalidatePath(back);
  redirect(`${back}?ok=${encodeURIComponent(read.parts.length ? "Saved. New bills on this contract are split by trade." : "Prices by trade taken off. New bills go to the contract's own trade.")}`);
}
