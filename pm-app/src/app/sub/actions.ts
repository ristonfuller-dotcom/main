"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSub } from "@/lib/auth";
import { num, safePath, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { submitInvoiceFromForm } from "@/lib/sub-invoice";
import { attachToBid, attachToExtraRequest, attachToSub, attachToSubInvoice, pickedFile } from "@/lib/files";

/** Back to a sub portal page, never anywhere else. */
const subPath = (b: string | null) => {
  const p = safePath(b, "/sub");
  return p === "/sub" || p.startsWith("/sub/") || p.startsWith("/sub?") || p.startsWith("/sub#") ? p : "/sub";
};

const go = (path: string, q: string): never => {
  revalidatePath("/sub", "layout");
  redirect(`${path}?${q}`);
};

export async function sendBid(fd: FormData) {
  await requireSub();
  const scopeId = text(fd, "scope_id")!;
  const path = `/sub/scopes/${scopeId}`;
  const amount = Number(String(fd.get("amount") ?? "").replace(/[$,\s]/g, ""));
  if (!String(fd.get("amount") ?? "").trim() || !Number.isFinite(amount) || amount < 0) go(path, `error=${encodeURIComponent("Enter your total price.")}`);
  let file: File | null = null;
  try {
    file = pickedFile(fd, "file");
  } catch (e) {
    go(path, `error=${encodeURIComponent((e as Error).message)}`);
  }
  const supabase = await createClient();
  // The scope checklist: every item answered in, out, or with its own price.
  const { data: items } = await supabase.from("scope_items").select("id, label").eq("scope_id", scopeId).order("sort");
  const answers: { item_id: string; answer: string; amount: number | null; note: string | null }[] = [];
  for (const it of items ?? []) {
    const answer = String(fd.get(`ans_${it.id}`) ?? "");
    const raw = String(fd.get(`amt_${it.id}`) ?? "").replace(/[$,\s]/g, "");
    if (!["in", "out", "price"].includes(answer)) go(path, `error=${encodeURIComponent(`Answer every checklist item. Missing: ${it.label}.`)}`);
    const amt = raw ? Number(raw) : null;
    if (answer === "price" && (amt == null || !Number.isFinite(amt) || amt < 0)) {
      go(path, `error=${encodeURIComponent(`Enter your price for "${it.label}", or mark it in or not included.`)}`);
    }
    answers.push({ item_id: it.id as string, answer, amount: answer === "price" ? amt : null, note: text(fd, `note_${it.id}`) });
  }
  const { data: bidId, error } = await supabase.rpc("submit_bid", {
    p_scope_id: scopeId,
    p_amount: amount,
    p_notes: text(fd, "notes") ?? "",
    p_exclusions: text(fd, "exclusions"),
  });
  if (error) go(path, `error=${encodeURIComponent(error.message)}`);
  if (answers.length) {
    const { error: aErr } = await supabase.rpc("submit_bid_answers", { p_bid_id: bidId, p_answers: answers });
    if (aErr) go(path, `error=${encodeURIComponent(`Your price was saved, but not your checklist: ${aErr.message}`)}`);
  }
  if (file && bidId) {
    const { data: scope } = await supabase.from("scopes").select("project_id").eq("id", scopeId).maybeSingle();
    try {
      await attachToBid(supabase, file, scope?.project_id as string, bidId as string);
    } catch (e) {
      go(path, `error=${encodeURIComponent(`Your price was sent, but the PDF didn't upload: ${(e as Error).message}`)}`);
    }
  }
  go(path, "sent=1");
}

export async function sendInvoice(fd: FormData) {
  await requireSub();
  const contractId = text(fd, "subcontract_id");
  const backField = text(fd, "back");
  const back = backField === "home" ? "/sub" : backField ? subPath(backField) : `/sub/contracts/${contractId}`;
  const supabase = await createClient();
  const error = await submitInvoiceFromForm(supabase, fd);
  go(back, error ? `error=${encodeURIComponent(error)}` : "sent=1#waivers");
}

/** Ask for a change order before doing or billing extra work. */
export async function askExtra(fd: FormData) {
  await requireSub();
  const back = subPath(text(fd, "back"));
  let file: File | null = null;
  try {
    file = pickedFile(fd, "ask_file");
  } catch (e) {
    go(back, `error=${encodeURIComponent((e as Error).message)}`);
  }
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("ask_sub_extra", {
    p_subcontract_id: text(fd, "subcontract_id"),
    p_amount: num(fd, "ask_amount"),
    p_reason: text(fd, "ask_reason") ?? "",
  });
  if (error) go(back, `error=${encodeURIComponent(error.message)}`);
  if (file) {
    try {
      const { data: r } = await supabase.from("sub_extra_requests").select("id, project_id").eq("id", id as string).single();
      await attachToExtraRequest(supabase, file, r as { id: string; project_id: string });
    } catch (e) {
      go(back, `error=${encodeURIComponent(`Your request was sent, but the file didn't attach (${(e as Error).message}).`)}`);
    }
  }
  go(back, "asked=1#extra");
}

export async function withdrawExtra(fd: FormData) {
  await requireSub();
  const supabase = await createClient();
  const { error } = await supabase.rpc("withdraw_sub_extra", { p_id: text(fd, "id") });
  go(subPath(text(fd, "back")), error ? `error=${encodeURIComponent(error.message)}` : "back=1#extra");
}

/** One tap: these dates work, or they don't (with a few words on when they could). */
export async function answerDates(fd: FormData) {
  await requireSub();
  const supabase = await createClient();
  const yes = text(fd, "answer") === "yes";
  const { error } = await supabase.rpc("answer_task_dates", {
    p_task_id: text(fd, "task_id"),
    p_start: text(fd, "start_date"),
    p_end: text(fd, "end_date"),
    p_can_make_it: yes,
    p_note: yes ? null : text(fd, "note"),
  });
  go(subPath(text(fd, "back")), error ? `error=${encodeURIComponent(error.message)}` : `dates=${yes ? "yes" : "no"}`);
}

/** Mark one of my to-do / punch items done (or not). */
export async function setMyTodoDone(fd: FormData) {
  await requireSub();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sub_set_todo_done", { p_id: text(fd, "id"), p_done: text(fd, "done") === "1" });
  revalidatePath("/sub", "layout");
  redirect(error ? `/sub?error=${encodeURIComponent(error.message)}` : "/sub?done=1");
}

/** A sub sends their insurance certificate or W-9. */
export async function sendPaperwork(fd: FormData) {
  const me = await requireSub();
  const supabase = await createClient();
  let msg: string | null = null;
  // "none" = no employees, "same" = on the liability certificate, "separate" = its own certificate.
  const wcPick = text(fd, "workers_comp");
  const covered = wcPick === "same" || wcPick === "separate";
  try {
    const { error } = await supabase.rpc("sub_update_paperwork", {
      p_insurance_expires: text(fd, "insurance_expires"),
      p_workers_comp_expires: covered ? text(fd, "workers_comp_expires") : null,
      p_workers_comp_exempt: wcPick ? wcPick === "none" : null, // not answered: leave it as it was,
    });
    if (error) throw new Error(error.message);
    const coi = pickedFile(fd, "insurance_file");
    if (coi) await attachToSub(supabase, coi, me.sub_id, "insurance");
    const wc = wcPick === "separate" ? pickedFile(fd, "workers_comp_file") : null;
    if (wc) await attachToSub(supabase, wc, me.sub_id, "workers_comp");
    const w9 = pickedFile(fd, "w9_file");
    if (w9) await attachToSub(supabase, w9, me.sub_id, "w9");
  } catch (e) {
    msg = (e as Error).message;
  }
  revalidatePath("/sub", "layout");
  redirect(msg ? `/sub/paperwork?error=${encodeURIComponent(msg)}` : "/sub/paperwork?saved=1");
}

/** "I'll bid" or "Not this time". */
export async function bidIntent(fd: FormData) {
  await requireSub();
  const scopeId = text(fd, "scope_id")!;
  const supabase = await createClient();
  const { error } = await supabase.rpc("sub_bid_intent", { p_scope_id: scopeId, p_response: text(fd, "response"), p_note: text(fd, "note") });
  go(`/sub/scopes/${scopeId}`, error ? `error=${encodeURIComponent(error.message)}` : `intent=${text(fd, "response")}`);
}

/** Sign my contract by typing my name. */
export async function signContract(fd: FormData) {
  await requireSub();
  const id = text(fd, "contract_id")!;
  const path = `/sub/contracts/${id}`;
  if (fd.get("agree") !== "on") go(path, `error=${encodeURIComponent("Tick the box to agree, then sign.")}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_subcontract", { p_id: id, p_name: text(fd, "signed_name") ?? "" });
  go(path, error ? `error=${encodeURIComponent(error.message)}` : "signed=1");
}

/** Upload a lien waiver for one of my invoices. */
export async function sendWaiver(fd: FormData) {
  await requireSub();
  const back = subPath(text(fd, "back"));
  const invoiceId = text(fd, "invoice_id")!;
  const kind = text(fd, "kind") === "unconditional" ? "unconditional" : "conditional";
  let file: File | null = null;
  try {
    file = pickedFile(fd, "waiver_file");
  } catch (e) {
    go(back, `error=${encodeURIComponent((e as Error).message)}`);
  }
  if (!file) go(back, `error=${encodeURIComponent("Pick the signed waiver (PDF or photo).")}`);
  const supabase = await createClient();
  const { data: inv } = await supabase.from("sub_invoices").select("id, project_id, status").eq("id", invoiceId).maybeSingle();
  if (!inv) go(back, `error=${encodeURIComponent("Invoice not found.")}`);
  if (kind === "unconditional" && inv!.status !== "paid") {
    go(back, `error=${encodeURIComponent("Send the unconditional waiver only after you've been paid. Before that, send the conditional one.")}`);
  }
  try {
    await attachToSubInvoice(supabase, file!, inv as { id: string; project_id: string }, "waiver");
  } catch (e) {
    go(back, `error=${encodeURIComponent((e as Error).message)}`);
  }
  const { error } = await supabase.rpc("sub_set_waiver", { p_invoice_id: invoiceId, p_kind: kind });
  go(back, error ? `error=${encodeURIComponent(error.message)}` : "waiver=1");
}

/** Sign the lien waiver the app filled in from my invoice. */
export async function signWaiver(fd: FormData) {
  await requireSub();
  const back = subPath(text(fd, "back"));
  const kind = text(fd, "kind") === "unconditional" ? "unconditional" : "conditional";
  if (fd.get("agree") !== "on") go(back, `error=${encodeURIComponent("Tick the box to agree, then sign the waiver.")}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_lien_waiver", {
    p_invoice_id: text(fd, "invoice_id"),
    p_kind: kind,
    p_name: text(fd, "signed_name") ?? "",
    p_title: text(fd, "signed_title"),
  });
  go(back, error ? `error=${encodeURIComponent(error.message)}` : "waiver=1");
}

/** Pick direct deposit (ACH, through QuickBooks) or check. */
export async function setPayMethod(fd: FormData) {
  await requireSub();
  const supabase = await createClient();
  const method = text(fd, "pay_method");
  const { error } = await supabase.rpc("sub_set_pay_method", { p_method: method, p_email: text(fd, "pay_email") });
  revalidatePath("/sub", "layout");
  redirect(error ? `/sub/money?error=${encodeURIComponent(error.message)}#pay` : `/sub/money?pay=${method === "ach" ? "ach" : "check"}#pay`);
}

/** "I added my bank" after filling in QuickBooks' secure form. */
export async function bankAdded() {
  await requireSub();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sub_bank_added");
  revalidatePath("/sub", "layout");
  redirect(error ? `/sub/money?error=${encodeURIComponent(error.message)}#pay` : "/sub/money?pay=ready#pay");
}
