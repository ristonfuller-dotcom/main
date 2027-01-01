"use server";

import { createHash } from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSub } from "@/lib/auth";
import { num, safePath, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { previewWaiver, submitInvoiceFromForm, type WaiverSignature } from "@/lib/sub-invoice";
import { loadContract } from "@/lib/contract";
import { pdfName, subcontractPdf } from "@/lib/contract-pdf";
import { requestOrigin } from "@/lib/origin";
import { signedFrom } from "@/lib/signature";
import { emailChangeAnswered, emailContractSigned, emailWaiverCopy } from "@/lib/sub-emails";
import { attachToBid, attachToExtraRequest, attachToSub, pickedFile } from "@/lib/files";
import { recordPaperWaiver, recordSupplierWaiver } from "@/lib/waiver-files";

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
  // They read and signed the waiver on the form: it goes with the invoice, or neither does.
  const seen = text(fd, "seen");
  let signature: WaiverSignature | undefined;
  if (seen) {
    const signed = await signatureFrom(fd, seen);
    if (typeof signed === "string") go(back, `error=${encodeURIComponent(signed)}#invoice`);
    else signature = signed;
  }
  const { error, id } = await submitInvoiceFromForm(supabase, fd, signature);
  if (signature && id) {
    const { data: w } = await supabase.from("lien_waivers").select("id").eq("sub_invoice_id", id).eq("kind", "conditional").maybeSingle();
    if (w) await emailWaiverCopy(w.id as string, await requestOrigin());
  }
  go(back, error ? `error=${encodeURIComponent(error)}#invoice` : signature ? "sent=signed" : "sent=1#waivers");
}

/** The lien waiver for the invoice being typed, to read and sign before it's sent. */
export async function previewInvoiceWaiver(fd: FormData): Promise<{ body: string; seen: string } | { error: string }> {
  await requireSub();
  const r = await previewWaiver(await createClient(), fd);
  return "error" in r ? r : { body: r.body, seen: createHash("md5").update(r.body).digest("hex") };
}

/** What was filled in under a waiver, ready to sign with. A string is what's missing. */
async function signatureFrom(fd: FormData, seen: string | null): Promise<WaiverSignature | string> {
  if (fd.get("agree") !== "on") return "Tick the box to agree, then sign the waiver.";
  const owe = text(fd, "owe");
  if (owe !== "yes" && owe !== "no") return "Answer whether you still owe a supplier or sub.";
  const amounts = fd.getAll("owe_amount").map((v) => String(v).replace(/[$,\s]/g, ""));
  const owed = owe === "yes" ? fd.getAll("owe_name").map((v, i) => ({ name: String(v).trim(), amount: amounts[i] ?? "" })).filter((r) => r.name || r.amount) : [];
  if (owe === "yes" && !owed.length) return "Enter who you still owe and how much.";
  const from = await signedFrom();
  return {
    p_name: text(fd, "signed_name") ?? "",
    p_title: text(fd, "signed_title"),
    p_kept: text(fd, "kept"),
    p_owed: owed,
    p_seen: seen ?? "",
    p_ip: from.ip,
    p_user_agent: from.userAgent,
  };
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
    // Check everything first, so a missing date doesn't leave half of it saved.
    const coi = pickedFile(fd, "insurance_file");
    const wc = wcPick === "separate" ? pickedFile(fd, "workers_comp_file") : null;
    const w9 = pickedFile(fd, "w9_file");
    if (coi && !text(fd, "insurance_expires")) throw new Error("Enter the date your liability insurance is good until. It's on the certificate (policy expiration).");
    if (covered && !text(fd, "workers_comp_expires")) throw new Error("Enter the date your workers comp is good until, or pick \"I have no employees\".");
    if (wcPick === "separate" && !wc) {
      const { data: had } = await supabase.from("documents").select("id").eq("sub_id", me.sub_id).eq("doc_kind", "workers_comp").limit(1);
      if (!had?.length) throw new Error("Add your workers comp certificate, or pick the answer that says it's on the certificate above.");
    }
    const { error } = await supabase.rpc("sub_update_paperwork", {
      p_insurance_expires: text(fd, "insurance_expires"),
      p_workers_comp_expires: covered ? text(fd, "workers_comp_expires") : null,
      p_workers_comp_exempt: wcPick ? wcPick === "none" : null, // not answered: leave it as it was,
    });
    if (error) throw new Error(error.message);
    if (coi) await attachToSub(supabase, coi, me.sub_id, "insurance");
    if (wc) await attachToSub(supabase, wc, me.sub_id, "workers_comp");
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

/** Sign my contract by typing my name. Both sides get the signed copy by email. */
export async function signContract(fd: FormData) {
  await requireSub();
  const id = text(fd, "contract_id")!;
  const path = `/sub/contracts/${id}`;
  const bad = (m: string) => go(path, `error=${encodeURIComponent(m)}#sign`);
  const name = text(fd, "signed_name");
  const title = text(fd, "signed_title");
  const seen = text(fd, "seen");
  if (fd.get("agree") !== "on") bad("Tick the box to agree, then sign.");
  if (!title) bad("Type your title (for example Owner), then sign.");
  if (!seen) bad("Reload this page, read the contract, then sign.");
  const from = await signedFrom();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_subcontract", {
    p_id: id, p_name: name ?? "", p_title: title, p_seen: seen, p_ip: from.ip, p_user_agent: from.userAgent,
  });
  if (error) go(path, `error=${encodeURIComponent(error.message)}`);
  const c = await loadContract(supabase, id);
  if (c) {
    const file = { filename: pdfName("Signed subcontract", c.doc.title, c.doc.job?.name), data: subcontractPdf(c) };
    await emailContractSigned(id, name!, file, await requestOrigin());
  }
  go(path, "signed=1");
}

/** Say yes or no to a change the office wants on my contract. */
export async function answerChange(fd: FormData) {
  await requireSub();
  const contractId = text(fd, "contract_id")!;
  const path = `/sub/contracts/${contractId}`;
  const id = text(fd, "change_id");
  const agree = text(fd, "answer") === "yes";
  const note = text(fd, "note");
  const supabase = await createClient();
  // Read it first: once it's answered it leaves the list.
  const { data: list } = await supabase.rpc("sub_changes_to_answer");
  const change = ((list ?? []) as { id: string; title: string; sub_change: number }[]).find((x) => x.id === id);
  if (!change) go(path, `error=${encodeURIComponent("This change was already answered or taken back.")}`);
  const from = await signedFrom();
  const { error } = await supabase.rpc("answer_sub_change", {
    p_id: id, p_agree: agree, p_name: text(fd, "signed_name"), p_note: note, p_ip: from.ip, p_user_agent: from.userAgent,
  });
  if (error) go(path, `error=${encodeURIComponent(error.message)}#changes`);
  await emailChangeAnswered(contractId, { title: change!.title, amount: Number(change!.sub_change) }, agree, note);
  go(path, `change=${agree ? "yes" : "no"}`);
}

/** My company's legal name and Alaska contractor registration, for contracts. */
export async function saveRegistration(fd: FormData) {
  await requireSub();
  const path = "/sub/paperwork";
  const name = text(fd, "legal_name");
  const no = text(fd, "license_no");
  const notNeeded = fd.get("license_not_needed") === "on";
  if (!name) go(path, `error=${encodeURIComponent("Type your company's exact legal name.")}`);
  if (!no && !notNeeded) go(path, `error=${encodeURIComponent("Enter your registration number, or tick that your work doesn't need one.")}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("sub_set_registration", { p_legal_name: name, p_license_no: no, p_not_needed: notNeeded });
  go(path, error ? `error=${encodeURIComponent(error.message)}` : "registered=1");
}

/** First time in: the legal name their contracts use, and their state registration. Nothing else opens until it's answered. */
export async function signUp(_prev: { error?: string }, fd: FormData): Promise<{ error?: string }> {
  await requireSub();
  const name = text(fd, "legal_name");
  const has = text(fd, "license");
  const no = has === "yes" ? text(fd, "license_no") : null;
  if (!name) return { error: "Type your company's exact legal name." };
  if (has !== "yes" && has !== "no" && has !== "later") return { error: "Pick the answer about your contractor registration." };
  if (has === "yes" && !no) return { error: "Type your registration number, or pick \"I don't have it with me\"." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("sub_set_registration", { p_legal_name: name, p_license_no: no, p_not_needed: has === "no" });
  if (error) return { error: error.message };
  revalidatePath("/sub", "layout");
  return {};
}

/** The signed waiver from an upload form. Lands back on the page with a message if there isn't a good one. */
function waiverFile(fd: FormData, back: string): File {
  let file: File | null = null;
  try {
    file = pickedFile(fd, "waiver_file");
  } catch (e) {
    go(back, `error=${encodeURIComponent((e as Error).message)}`);
  }
  return file ?? go(back, `error=${encodeURIComponent("Pick the signed waiver (PDF or photo).")}`);
}

/** Upload a lien waiver I signed on paper for one of my invoices. */
export async function sendWaiver(fd: FormData) {
  await requireSub();
  const back = subPath(text(fd, "back"));
  const kind = text(fd, "kind") === "unconditional" ? "unconditional" : "conditional";
  const file = waiverFile(fd, back);
  const supabase = await createClient();
  const { data: inv } = await supabase.from("sub_invoices").select("id, project_id, status").eq("id", text(fd, "invoice_id")!).maybeSingle();
  if (!inv) go(back, `error=${encodeURIComponent("Invoice not found.")}`);
  if (kind === "unconditional" && inv!.status !== "paid") {
    go(back, `error=${encodeURIComponent("Send the unconditional waiver only after you've been paid. Before that, send the conditional one.")}`);
  }
  const error = await recordPaperWaiver(supabase, file, inv as { id: string; project_id: string }, kind);
  go(back, error ? `error=${encodeURIComponent(error)}` : "waiver=1");
}

/** Upload a waiver signed by one of my suppliers or subs. */
export async function sendSupplierWaiver(fd: FormData) {
  await requireSub();
  const back = subPath(text(fd, "back"));
  const file = waiverFile(fd, back);
  const supabase = await createClient();
  const error = await recordSupplierWaiver(supabase, file, text(fd, "id")!);
  go(back, error ? `error=${encodeURIComponent(error)}` : "waiver=1");
}

/** Sign the lien waiver the app filled in from my invoice. */
export async function signWaiver(fd: FormData) {
  await requireSub();
  const back = subPath(text(fd, "back"));
  const kind = text(fd, "kind") === "unconditional" ? "unconditional" : "conditional";
  const fail = (m: string): never => go(back, `error=${encodeURIComponent(m)}#waivers`);
  const signature = await signatureFrom(fd, text(fd, "seen"));
  if (typeof signature === "string") return fail(signature);
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("sign_lien_waiver", {
    p_invoice_id: text(fd, "invoice_id"),
    p_kind: kind,
    p_cleared: fd.get("cleared") === "on",
    ...signature,
    p_seen: signature.p_seen || null,
  });
  if (error) fail(error.message);
  await emailWaiverCopy(id as string, await requestOrigin());
  go(back, "waiver=1");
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
