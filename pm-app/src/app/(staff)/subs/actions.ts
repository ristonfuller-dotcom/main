"use server";

import { clearQboNote, leaveQboNote } from "@/lib/qbo-note";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getProfile, requireStaff } from "@/lib/auth";
import { num, safePath, text } from "@/lib/form";
import { todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { readSplit } from "@/lib/bill-split";
import { submitInvoiceFromForm } from "@/lib/sub-invoice";
import { attachContractScan, attachToSub, pickedFile } from "@/lib/files";
import { recordPaperWaiver, recordSupplierWaiver } from "@/lib/waiver-files";
import { emailAwardResults, emailExtraAnswer, emailInvites, emailInvoiceStatus, emailPaymentCameBack, emailWaiversReady } from "@/lib/sub-emails";
import { requestOrigin } from "@/lib/origin";
import { autoSendBills, sentToQuickBooks } from "@/lib/qbo-sync";
import { paidRef, resolvePaidMethod, type SubPaySetup } from "@/lib/ach";

const go = (path: string, error?: string): never => {
  revalidatePath(path);
  redirect(`${path}${error ? `${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(error)}` : ""}`);
};
/** Land with a short "done" message, or the error if there was one. */
const done = (path: string, error: string | null | undefined, ok: string): never => {
  if (error) go(path, error);
  revalidatePath(path);
  redirect(`${path}${path.includes("?") ? "&" : "?"}ok=${encodeURIComponent(ok)}`);
};
/** Where to land after an action: the form's "back" field, or a fallback. */
const backTo = (fd: FormData, fallback: string) => {
  return safePath(text(fd, "back"), fallback);
};

function subFields(fd: FormData) {
  return {
    name: text(fd, "name"),
    trade: text(fd, "trade"),
    contact_name: text(fd, "contact_name"),
    email: text(fd, "email")?.toLowerCase() ?? null,
    phone: text(fd, "phone"),
    address: text(fd, "address"),
    notes: text(fd, "notes"),
  };
}

export async function saveSub(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  const fields = subFields(fd);
  if (!fields.name) go(id ? `/subs/${id}` : "/subs", "A sub needs a name.");
  const supabase = await createClient();
  if (id) {
    const { error } = await supabase.from("subs").update(fields).eq("id", id);
    done(`/subs/${id}`, error?.message, "Saved.");
  }
  const { data, error } = await supabase.from("subs").insert(fields).select("id").single();
  if (error || !data) go("/subs", error?.message ?? "Could not add the sub.");
  done(`/subs/${(data as { id: string }).id}`, null, "Sub added. Add their paperwork below when you have it.");
}

export async function deleteSub(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("subs").delete().eq("id", id);
  if (error) go(`/subs/${id}`, error.code === "23503" ? "This sub has contracts, so it can't be deleted." : error.message);
  go("/subs");
}

// ---------------------------------------------------------------------------
// Scopes of work
// ---------------------------------------------------------------------------

export async function saveScope(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id");
  const title = text(fd, "title");
  const base = `/projects/${projectId}/scopes`;
  if (!title) go(id ? `${base}/${id}` : base, "Give the package a name.");
  const supabase = await createClient();
  const fields = {
    title,
    trade: text(fd, "trade"),
    description: text(fd, "description"),
    budget_line_id: text(fd, "budget_line_id"),
    bid_due: text(fd, "bid_due"),
  };
  if (id) {
    const { error } = await supabase.from("scopes").update(fields).eq("id", id);
    done(`${base}/${id}`, error?.message, "Saved.");
  }
  const { data, error } = await supabase
    .from("scopes")
    .insert({ ...fields, project_id: projectId })
    .select("id")
    .single();
  if (error || !data) go(base, error?.message ?? "Could not add the scope.");
  go(`${base}/${(data as { id: string }).id}`);
}

export async function deleteScope(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("scopes").delete().eq("id", text(fd, "id")!);
  go(`/projects/${projectId}/scopes`, error?.message);
}

export async function setScopeStatus(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id")!;
  const to = text(fd, "to");
  const path = `/projects/${projectId}/scopes/${id}`;
  if (!to || !["draft", "bidding", "closed"].includes(to)) go(path, "Unknown status.");
  const supabase = await createClient();
  const { error } = await supabase.from("scopes").update({ status: to }).eq("id", id);
  go(path, error?.message);
}

export async function saveInvites(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const path = `/projects/${projectId}/scopes/${scopeId}`;
  const wanted = new Set(fd.getAll("sub_ids").map(String));
  const supabase = await createClient();
  const { data: current } = await supabase.from("scope_invites").select("sub_id").eq("scope_id", scopeId);
  const have = new Set((current ?? []).map((r) => r.sub_id as string));
  const add = [...wanted].filter((s) => !have.has(s));
  const remove = [...have].filter((s) => !wanted.has(s));
  if (add.length) {
    const { error } = await supabase.from("scope_invites").insert(add.map((sub_id) => ({ scope_id: scopeId, sub_id })));
    if (error) go(path, error.message);
    await emailInvites([scopeId], { subIds: add, origin: await requestOrigin() });
  }
  if (remove.length) {
    const { error } = await supabase.from("scope_invites").delete().eq("scope_id", scopeId).in("sub_id", remove);
    if (error) go(path, error.message);
  }
  go(path);
}

export async function awardBid(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const supabase = await createClient();
  const { data: contractId, error } = await supabase.rpc("award_bid", { p_bid_id: text(fd, "bid_id") });
  if (error || !contractId) go(`/projects/${projectId}/scopes/${scopeId}`, error?.message ?? "Couldn't award that bid.");
  // The other bidders hear now. The winner hears once you send the filled-in contract.
  await emailAwardResults(contractId as string, await requestOrigin());
  done(
    `/projects/${projectId}/contracts/${contractId}`,
    null,
    "Awarded and added to the job's budget. Now fill in the scope and dates, then send the contract to the sub to sign.",
  );
}

// ---------------------------------------------------------------------------
// Sub invoices
// ---------------------------------------------------------------------------

/** QuickBooks' reason for a failed send goes in a note, not in the page address. */
const autoSend = async (supabase: Awaited<ReturnType<typeof createClient>>, ids: string[]) => {
  const sent = await autoSendBills(supabase, ids, (await getProfile())?.role === "owner");
  if (sent && !sent.ok) {
    await leaveQboNote({ error: sent.note });
    return { ok: false, note: "Approved, but it didn't all reach QuickBooks." };
  }
  await clearQboNote();
  return sent;
};

export async function approveInvoice(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  // "Approve without the extra" takes the extra work off the bill first.
  const deny = fd.get("deny_extra") === "1" ? text(fd, "extra_reason") ?? "" : null;
  const id = text(fd, "invoice_id")!;
  const { error } = await supabase.rpc("approve_sub_invoice", { p_invoice_id: id, p_deny_extra_reason: deny });
  let sent: Awaited<ReturnType<typeof autoSend>> = null;
  if (!error) {
    await emailInvoiceStatus(id, await requestOrigin());
    sent = await autoSend(supabase, [id]);
  }
  const ok = deny !== null ? "Approved without the extra. The sub was told why." : "Approved. It's in the job's costs.";
  done(
    backTo(fd, "/subs"),
    error?.message ?? (sent && !sent.ok ? sent.note : null),
    sent ? `${ok} ${sent.note}` : deny !== null ? ok : `${ok} Pay it, then press Mark paid.`,
  );
}

/** Yes or no to extra work a sub asked about before billing it. */
export async function answerExtra(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const answer = text(fd, "answer");
  const back = backTo(fd, "/bills");
  if (answer !== "yes" && answer !== "no") go(back, "Approve it or deny it.");
  const supabase = await createClient();
  const { error } = await supabase.rpc("answer_sub_extra", { p_id: id, p_approve: answer === "yes", p_note: text(fd, "note") });
  if (!error) await emailExtraAnswer(id, await requestOrigin());
  done(back, error?.message, answer === "yes" ? "Approved. It's on their contract now, and they can bill it." : "Denied. The sub was told why.");
}

export async function rejectInvoice(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.rpc("reject_sub_invoice", {
    p_invoice_id: text(fd, "invoice_id"),
    p_reason: text(fd, "reason") ?? "",
  });
  if (!error) await emailInvoiceStatus(text(fd, "invoice_id")!, await requestOrigin());
  // A bill already sent stays in QuickBooks until someone deletes it there, so say so.
  const inQbo = error ? null : await sentToQuickBooks(supabase, text(fd, "invoice_id")!);
  done(
    backTo(fd, "/subs"),
    error?.message ?? (inQbo ? `Sent back to the sub. ${inQbo}` : null),
    "Sent back to the sub with your reason.",
  );
}

/**
 * Date, check # or ACH, from the "Mark paid" form. "How" left on "Their usual
 * way" uses the sub's setup: direct deposit once their bank is in QuickBooks,
 * else check.
 */
async function paymentFields(supabase: Awaited<ReturnType<typeof createClient>>, invoiceId: string, fd: FormData) {
  const { data: inv } = await supabase.from("sub_invoices").select("sub_id").eq("id", invoiceId).maybeSingle();
  const { data: sub } = inv
    ? await supabase.from("subs").select("pay_method, ach_status").eq("id", inv.sub_id as string).maybeSingle()
    : { data: null };
  const method = resolvePaidMethod(text(fd, "paid_method"), sub as SubPaySetup | null);
  return { paid_date: text(fd, "paid_date") ?? todayLocal(), paid_method: method, paid_ref: paidRef(method, text(fd, "paid_ref")) };
}

export async function markInvoicePaid(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const payment = await paymentFields(supabase, text(fd, "invoice_id")!, fd);
  const { error } = await supabase
    .from("sub_invoices")
    .update({ status: "paid", ...payment })
    .eq("id", text(fd, "invoice_id")!)
    .eq("status", "approved");
  if (!error) await emailInvoiceStatus(text(fd, "invoice_id")!, await requestOrigin());
  done(backTo(fd, "/subs"), error?.message, "Marked paid.");
}

/** Fix or fill in an invoice's details, and keep a note on it (staff only). */
export async function saveInvoiceDetails(fd: FormData) {
  await requireStaff();
  const from = text(fd, "period_from");
  const to = text(fd, "period_to");
  const back = backTo(fd, "/bills");
  if (from && to && to < from) go(back, "The work period ends before it starts.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("sub_invoices")
    .update({
      invoice_no: text(fd, "invoice_no"),
      invoice_date: text(fd, "invoice_date") ?? todayLocal(),
      due_date: text(fd, "due_date"),
      period_from: from,
      period_to: to,
      description: text(fd, "description"),
      notes: text(fd, "notes"),
    })
    .eq("id", text(fd, "invoice_id")!);
  if (error) go(back, error.message);
  if (fd.has("has_final")) {
    const { error: finalError } = await supabase.rpc("set_invoice_final", { p_invoice_id: text(fd, "invoice_id"), p_final: fd.get("is_final") === "on" });
    if (finalError) go(back, finalError.message);
  }
  done(back, null, "Invoice details saved.");
}

/** One bill, several trades: how much of it is each trade's. All rows blank takes the split off. */
export async function saveInvoiceSplit(fd: FormData) {
  await requireStaff();
  const id = text(fd, "invoice_id")!;
  const back = backTo(fd, "/bills");
  const supabase = await createClient();
  const { data: inv, error: missing } = await supabase.from("sub_invoices").select("amount").eq("id", id).maybeSingle();
  if (missing || !inv) return go(back, missing?.message ?? "Invoice not found");
  const amounts = fd.getAll("split_amount").map(String);
  const read = readSplit(Number(inv.amount), fd.getAll("split_account").map((a, n) => ({ account: String(a), amount: amounts[n] ?? "" })));
  if ("error" in read) return go(back, read.error);
  const { error } = await supabase.rpc("set_sub_invoice_split", { p_invoice_id: id, p_split: read.parts });
  done(back, error?.message, read.parts.length ? "Split saved. Each trade gets its part." : "The whole bill is on the contract's trade again.");
}

/** Staff drop in an invoice (and its PDF) that a sub emailed or mailed. */
export async function enterInvoice(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const error = await submitInvoiceFromForm(supabase, fd);
  done(backTo(fd, "/subs"), error, "Invoice added. Check it and approve it under 1. To approve.");
}

/** Month-end: approve every ticked invoice in one click. */
export async function approveInvoices(fd: FormData) {
  await requireStaff();
  const ids = fd.getAll("invoice_ids").map(String).filter(Boolean);
  if (!ids.length) go(backTo(fd, "/subs"), "Tick the invoices to approve.");
  const supabase = await createClient();
  const failed: string[] = [];
  const approved: string[] = [];
  for (const id of ids) {
    const { error } = await supabase.rpc("approve_sub_invoice", { p_invoice_id: id });
    if (error) failed.push(error.message);
    else {
      approved.push(id);
      await emailInvoiceStatus(id, await requestOrigin());
    }
  }
  const back = backTo(fd, "/subs");
  const sent = await autoSend(supabase, approved);
  if (sent && !failed.length) done(back, sent.ok ? null : sent.note, `Approved ${approved.length}. ${sent.note}`);
  if (sent) failed.push(sent.note);
  if (failed.length) go(back, `${approved.length} approved, ${ids.length - approved.length} not: ${failed.join(" ")}`);
  revalidatePath(back);
  redirect(`${back}${back.includes("?") ? "&" : "?"}approved=${ids.length}`);
}

/** Mark every ticked approved invoice as paid. Ones that aren't ready (pay checklist) are skipped and named. */
export async function payInvoices(fd: FormData) {
  await requireStaff();
  const ids = fd.getAll("invoice_ids").map(String).filter(Boolean);
  const back = backTo(fd, "/subs");
  if (!ids.length) go(back, "Tick the invoices you paid.");
  const supabase = await createClient();
  const failed: string[] = [];
  let paid = 0;
  for (const id of ids) {
    const { data, error } = await supabase
      .from("sub_invoices")
      .update({ status: "paid", ...(await paymentFields(supabase, id, fd)) })
      .eq("id", id)
      .eq("status", "approved")
      .select("id");
    if (error) failed.push(error.message);
    else if (data?.length) {
      paid++;
      await emailInvoiceStatus(id, await requestOrigin());
    }
  }
  if (failed.length) go(back, `${paid} marked paid, ${failed.length} not. ${failed.join(" ")}`);
  done(back, null, `Marked ${paid} invoice${paid === 1 ? "" : "s"} paid.`);
}

// ---------------------------------------------------------------------------
// Paperwork: insurance, W-9, lien waivers. Retainage release.
// ---------------------------------------------------------------------------

export async function savePaperwork(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const back = `/subs/${id}`;
  let coi: File | null = null;
  let wc: File | null = null;
  let w9: File | null = null;
  try {
    coi = pickedFile(fd, "insurance_file");
    wc = pickedFile(fd, "workers_comp_file");
    w9 = pickedFile(fd, "w9_file");
  } catch (e) {
    go(back, (e as Error).message);
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("subs")
    .update({
      insurance_expires: text(fd, "insurance_expires"),
      workers_comp_expires: text(fd, "workers_comp_expires"),
      workers_comp_exempt: fd.get("workers_comp_exempt") === "on",
      w9_received: fd.get("w9_received") === "on" || !!w9,
      license_no: text(fd, "license_no"),
      license_not_needed: fd.get("license_not_needed") === "on" && !text(fd, "license_no"),
      legal_name: text(fd, "legal_name"),
    })
    .eq("id", id);
  if (error) go(back, error.message);
  try {
    if (coi) await attachToSub(supabase, coi, id, "insurance");
    if (wc) await attachToSub(supabase, wc, id, "workers_comp");
    if (w9) await attachToSub(supabase, w9, id, "w9");
  } catch (e) {
    go(back, `Saved, but a file didn't upload: ${(e as Error).message}`);
  }
  go(back);
}

/** The file from a waiver upload form, or back to the page with a message. */
function waiverFile(fd: FormData, back: string): File {
  let file: File | null = null;
  try {
    file = pickedFile(fd, "waiver_file");
  } catch (e) {
    go(back, (e as Error).message);
  }
  return file ?? go(back, "Pick the signed waiver (PDF or photo). A paper waiver only counts with its file.");
}

/** Record a waiver signed on paper. Before payment it's the conditional one, after payment the unconditional one. */
export async function saveWaiver(fd: FormData) {
  await requireStaff();
  const back = backTo(fd, "/subs");
  const file = waiverFile(fd, back);
  const supabase = await createClient();
  const { data: inv } = await supabase.from("sub_invoices").select("id, project_id, status").eq("id", text(fd, "invoice_id")!).maybeSingle();
  if (!inv) go(back, "Invoice not found.");
  const kind = inv!.status === "paid" ? "unconditional" : "conditional";
  const error = await recordPaperWaiver(supabase, file, inv as { id: string; project_id: string }, kind);
  done(back, error, `Paper ${kind} waiver saved.`);
}

/** Ask for a waiver from one of a sub's suppliers, upload it, or say it isn't needed. */
export async function supplierWaiver(fd: FormData) {
  await requireStaff();
  const back = backTo(fd, "/bills");
  const id = text(fd, "id");
  const supabase = await createClient();
  if (fd.get("skip") === "1") {
    const { error } = await supabase.rpc("skip_supplier_waiver", { p_id: id });
    done(back, error?.message, "OK, that supplier's waiver isn't needed.");
  }
  if (id) done(back, await recordSupplierWaiver(supabase, waiverFile(fd, back), id), "Supplier's waiver saved.");
  const { error } = await supabase.rpc("ask_supplier_waiver", { p_invoice_id: text(fd, "invoice_id"), p_name: text(fd, "name") ?? "" });
  done(back, error?.message, "Added. The bill can't be paid until that waiver is in, and the sub sees it in their portal.");
}

/** A check bounced or a direct deposit was returned: the bill is owed again. */
export async function paymentCameBack(fd: FormData) {
  await requireStaff();
  const back = backTo(fd, "/bills");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payment_came_back", { p_invoice_id: text(fd, "invoice_id"), p_note: text(fd, "note") });
  if (error) go(back, error.message);
  const ids = (data ?? []) as string[];
  const origin = await requestOrigin();
  for (const id of ids) await emailPaymentCameBack(id, origin);
  const { data: links } = await supabase.from("qbo_links").select("qbo_id").in("local_id", ids).not("qbo_id", "is", null);
  done(
    back,
    null,
    `${ids.length === 1 ? "The bill is" : `All ${ids.length} bills on that payment are`} back under Pay these, and the sub was told.${links?.length ? " Now void the payment in QuickBooks too." : ""}`,
  );
}

/** The property owner and address a job's lien waivers need. */
export async function saveWaiverDetails(fd: FormData) {
  await requireStaff();
  const back = backTo(fd, "/bills");
  const id = text(fd, "project_id")!;
  // Only what was typed: a blank box never wipes what's there.
  const typed = Object.fromEntries(["property_owner", "address", "legal_description"].map((k) => [k, text(fd, k)]).filter(([, v]) => v));
  if (!Object.keys(typed).length) go(back, "Enter the property owner and the address.");
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update(typed).eq("id", id);
  if (error) go(back, error.message);
  await emailWaiversReady(id, await requestOrigin());
  done(back, null, "Saved. It goes on every lien waiver for this job.");
}

export async function releaseRetainage(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("release_retainage", { p_subcontract_id: text(fd, "subcontract_id") });
  if (error || !data) go(backTo(fd, "/subs"), error?.message ?? "Couldn't release the retainage.");
  // The sub signs the final waiver before it's paid.
  await emailInvoiceStatus(data as string, await requestOrigin());
  // The release is a bill that's approved from the start, so it goes over like any other.
  const sent = await autoSend(supabase, [data as string]);
  done(backTo(fd, "/subs"), sent && !sent.ok ? sent.note : null, "Released. It's on Bills under Pay these, and the sub was asked to sign the final lien waiver.");
}

export async function setRetainage(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const pct = Math.max(0, Math.min(50, num(fd, "retainage_pct")));
  const { error } = await supabase.from("subcontracts").update({ retainage_pct: pct }).eq("id", text(fd, "subcontract_id")!);
  go(backTo(fd, "/subs"), error?.message);
}

/** Online only: a 7-day link for this sub to pick a password and sign in, for the owner to text or email them. */
export async function makeSubLink(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const { isOnline, makeLoginLink } = await import("@/lib/local/online");
  if (!isOnline()) go(`/subs/${id}`, "Sign-in links only work once the app is online.");
  const supabase = await createClient();
  const { data: sub } = await supabase.from("subs").select("email").eq("id", id).maybeSingle();
  const email = (sub?.email as string | null)?.trim().toLowerCase();
  if (!email) go(`/subs/${id}`, "Add the sub's email first. The link signs them in as that email.");
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const link = await makeLoginLink(email!, "/sub", origin, 24 * 7, "password");
  revalidatePath(`/subs/${id}`);
  redirect(`/subs/${id}?link=${encodeURIComponent(link)}`);
}

/** A contract the sub signed on paper (or in person), with the scan if there is one. */
export async function markContractSigned(fd: FormData) {
  await requireStaff();
  const back = backTo(fd, "/subs");
  const id = text(fd, "contract_id")!;
  const name = text(fd, "signed_name");
  if (!name) go(back, "Type the name of the person who signed.");
  let scan: File | null = null;
  try {
    scan = pickedFile(fd, "scan");
  } catch (e) {
    go(back, (e as Error).message);
  }
  const supabase = await createClient();
  const now = new Date().toISOString();
  // Signed on paper counts as sent: it shows in their portal. First, because signing locks the rest.
  await supabase.from("subcontracts").update({ sent_at: now }).eq("id", id).is("sent_at", null);
  const { data: c, error } = await supabase
    .from("subcontracts")
    .update({ signed_at: now, signed_name: name, signed_title: text(fd, "signed_title"), signed_how: "paper" })
    .eq("id", id)
    .is("signed_at", null)
    .select("project_id")
    .maybeSingle();
  if (error || !c) go(back, error?.message ?? "This contract is already signed.");
  if (scan) {
    try {
      await attachContractScan(supabase, scan, { project_id: c!.project_id as string, subcontract_id: id });
    } catch (e) {
      go(back, `Marked signed, but the scan didn't upload: ${(e as Error).message}`);
    }
  }
  done(back, null, scan ? "Marked signed, with the scan." : "Marked signed. Add a scan of the paper copy when you have it.");
}

/** Add the scan of a contract that was signed on paper. */
export async function addContractScan(fd: FormData) {
  await requireStaff();
  const back = backTo(fd, "/subs");
  const id = text(fd, "contract_id")!;
  const supabase = await createClient();
  const { data: c } = await supabase.from("subcontracts").select("project_id, signed_how").eq("id", id).maybeSingle();
  if (c?.signed_how !== "paper") go(back, "Only a contract signed on paper takes a scan.");
  let problem: string | null = null;
  try {
    const scan = pickedFile(fd, "scan");
    if (!scan) throw new Error("Pick the scan first (PDF or photo).");
    await attachContractScan(supabase, scan, { project_id: c!.project_id as string, subcontract_id: id });
  } catch (e) {
    problem = (e as Error).message;
  }
  done(back, problem, "Scan added.");
}

// ---------------------------------------------------------------------------
// Direct deposit (ACH) through QuickBooks Bill Pay
// ---------------------------------------------------------------------------

/** Move a sub's direct deposit setup along: request sent, bank on file, or back to checks. */
export async function setAchStatus(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id")!;
  const status = text(fd, "status") ?? "";
  const supabase = await createClient();
  const email = text(fd, "pay_email")?.toLowerCase() ?? null;
  if (email) {
    const { error } = await supabase.from("subs").update({ pay_email: email }).eq("id", id);
    if (error) go(`/subs/${id}`, error.message);
  }
  const { error } = await supabase.rpc("staff_set_ach_status", { p_sub_id: id, p_status: status });
  const ok =
    status === "invited" ? "Noted. They'll fill in QuickBooks' bank form; tap \"Bank is on file\" once QuickBooks shows it."
    : status === "ready" ? "Direct deposit is ready. Pay their bills in QuickBooks Bill Pay by ACH."
    : status === "asked" ? "Set to direct deposit. Next: send the QuickBooks bank form."
    : "Back to checks.";
  done(`/subs/${id}`, error?.message, ok);
}
