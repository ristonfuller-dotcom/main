import "server-only";
import { readBill, suggestSplit } from "./bill-reader";
import { tradesLeft, type SplitPart } from "./bill-split";
import { tradesNamed } from "./qbo-trades";
import { num, text } from "./form";
import { attachToSubInvoice, pickedFile } from "./files";
import { recordPaperWaiver } from "./waiver-files";
import { madeOutMissing } from "./made-out";
import { lines, pdfPages } from "./pdf-text";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** The invoice itself, as submit_sub_invoice and the waiver preview take it. */
function invoiceArgs(fd: FormData) {
  const contractId = text(fd, "subcontract_id");
  if (!contractId) return { problem: "Pick the job and contract this invoice is for." };
  // "Is any of this extra work?" A yes with no readable amount must not go through as a no.
  const extra = text(fd, "extra") === "yes" ? num(fd, "extra_amount", NaN) : 0;
  if (!Number.isFinite(extra) || extra < 0 || (text(fd, "extra") === "yes" && extra === 0)) return { problem: "Enter how much of this invoice is extra work." };
  return {
    args: {
      p_subcontract_id: contractId,
      p_invoice_no: text(fd, "invoice_no") ?? "",
      p_invoice_date: text(fd, "invoice_date"),
      p_amount: num(fd, "amount"),
      p_description: text(fd, "description") ?? "",
      p_due_date: text(fd, "due_date"),
      p_period_from: text(fd, "period_from"),
      p_period_to: text(fd, "period_to"),
      p_extra_amount: extra,
      p_extra_reason: extra > 0 ? text(fd, "extra_reason") : null,
    },
  };
}

/** The lien waiver this invoice would get, before it's sent. Nothing is saved. */
export async function previewWaiver(supabase: DB, fd: FormData): Promise<{ body: string } | { error: string }> {
  const { args, problem } = invoiceArgs(fd);
  if (!args) return { error: problem };
  const { data, error } = await supabase.rpc("preview_invoice_waiver", { ...args, p_final: fd.get("is_final") === "on" });
  return error ? { error: nextNumber(error.message, args.p_invoice_no) } : { body: data as string };
}

/** The sub's signature on the waiver, sent along with the invoice. */
export type WaiverSignature = {
  p_name: string;
  p_title: string | null;
  p_kept: string | null;
  p_owed: { name: string; amount: string }[];
  p_seen: string;
  p_ip: string | null;
  p_user_agent: string | null;
};

/**
 * Sends a sub invoice from a form (contract, number, date, amount, note, PDF).
 * Used by subs in their portal and by staff dropping in a PDF a sub emailed.
 * With a signature, the conditional lien waiver is signed in the same step:
 * both go through, or neither does.
 * error = what went wrong. id is set when the invoice itself was sent.
 */
export async function submitInvoiceFromForm(supabase: DB, fd: FormData, signature?: WaiverSignature): Promise<{ error: string | null; id: string | null }> {
  const sent = await sendFromForm(supabase, fd, signature);
  return typeof sent === "string" ? { error: sent, id: null } : sent;
}

async function sendFromForm(supabase: DB, fd: FormData, signature?: WaiverSignature): Promise<string | { error: string | null; id: string }> {
  let file: File | null;
  let waiver: File | null;
  let extraFile: File | null;
  try {
    file = pickedFile(fd);
    waiver = pickedFile(fd, "waiver");
    extraFile = text(fd, "extra") === "yes" ? pickedFile(fd, "extra_file") : null;
  } catch (e) {
    return (e as Error).message;
  }
  const { args, problem } = invoiceArgs(fd);
  if (!args) return problem;
  const final = fd.get("is_final") === "on";
  const { data, error } = signature
    ? await supabase.rpc("send_signed_invoice", { ...args, p_final: final, ...signature })
    : await supabase.rpc("submit_sub_invoice", args);
  if (error) return nextNumber(error.message, args.p_invoice_no);
  const id = data as string;
  await splitByTrade(supabase, id, file, args.p_description);
  if (final && !signature) {
    const { error: finalError } = await supabase.rpc("set_invoice_final", { p_invoice_id: id, p_final: true });
    if (finalError) return { id, error: `The invoice was sent, but it isn't marked as the last one: ${finalError.message}` };
  }
  if (!file && !waiver && !extraFile) return { id, error: null };
  const { data: inv } = await supabase.from("sub_invoices").select("id, project_id").eq("id", id).maybeSingle();
  try {
    if (!inv) throw new Error("invoice not found");
    if (file) await attachToSubInvoice(supabase, file, inv as { id: string; project_id: string });
    if (file) await checkMadeOut(supabase, file, inv as { id: string; project_id: string });
    if (extraFile) await attachToSubInvoice(supabase, extraFile, inv as { id: string; project_id: string });
    const waiverError = waiver ? await recordPaperWaiver(supabase, waiver, inv as { id: string; project_id: string }, "conditional") : null;
    if (waiverError) throw new Error(waiverError);
  } catch (e) {
    return { id, error: `The invoice was sent, but a file didn't attach (${(e as Error).message}).` };
  }
  return { id, error: null };
}

/**
 * Looks for the property's owner and address on the PDF, so the office sees when
 * an invoice is made out wrong. It never stops the sub.
 */
async function checkMadeOut(supabase: DB, file: File, inv: { id: string; project_id: string }) {
  if (file.type !== "application/pdf") return;
  try {
    // Staff read the job itself. A sub gets only who to make invoices out to.
    const { data: job } = await supabase.from("projects").select("property_owner, address").eq("id", inv.project_id).maybeSingle();
    const { data: mine } = job ? { data: null } : await supabase.rpc("sub_invoice_to");
    const to = job ?? ((mine ?? []) as { project_id: string; property_owner: string | null; address: string | null }[]).find((j) => j.project_id === inv.project_id);
    if (!to) return;
    const words: string[] = [];
    for await (const page of pdfPages(new Uint8Array(await file.arrayBuffer()))) words.push(...lines(page).flat().map((p) => p.text));
    const missing = madeOutMissing(words.join(" "), to as { property_owner: string | null; address: string | null });
    if (!missing) return;
    const { error } = await supabase.rpc("note_invoice_made_out", { p_invoice_id: inv.id, p_missing: missing });
    if (error) console.error("Invoice name not checked:", error.message);
  } catch (e) {
    console.error("Invoice name not checked:", (e as Error).message);
  }
}

/** Some subs keep one invoice number for every progress bill on a job. Tell them what to call this one. */
export function nextNumber(message: string, no: string): string {
  if (!/ was already sent\./.test(message)) return message;
  const [, base, n] = /^(.*?)(?:-(\d))?$/.exec(no.trim())!;
  return `${message} If this is the next bill on the same job, call it "${base}-${Number(n ?? 1) + 1}".`;
}

/**
 * Fills in a new bill's split by trade from its PDF, so the sub types only the
 * total. Never in the way: if anything goes wrong the bill is still sent, and
 * the office splits it on Bills like any other.
 */
async function splitByTrade(supabase: DB, id: string, file: File | null, description: string) {
  try {
    const { data: inv } = await supabase.from("sub_invoices").select("amount, extra_amount, extra_reason, subcontract_id, sub_id").eq("id", id).single();
    if (!inv) return;
    const [{ data: c }, { data: others }, { data: sub }] = await Promise.all([
      supabase.from("subcontracts").select("title, trade_prices").eq("id", inv.subcontract_id).single(),
      supabase.from("sub_invoices").select("status, amount, is_retainage_release, extra_amount, extra_account, split").eq("subcontract_id", inv.subcontract_id).neq("id", id),
      supabase.from("subs").select("trade").eq("id", inv.sub_id).maybeSingle(),
    ]);
    if (!c || !others) return;
    const earlier = others.filter((o) => o.status !== "rejected" && !o.is_retainage_release).map((o) => ({ amount: Number(o.amount), split: o.split as SplitPart[] | null }));
    const inTitle = tradesNamed(c.title ?? "");
    const s = suggestSplit({
      amount: Number(inv.amount),
      reading: file?.type === "application/pdf" ? await readBill(new Uint8Array(await file.arrayBuffer())) : null,
      contractTrades: inTitle.length ? inTitle : tradesNamed(sub?.trade ?? ""),
      prices: tradesLeft(c.trade_prices as SplitPart[] | null, others),
      earlier,
      hint: `${description} ${file?.name ?? ""}`,
      extra: Number(inv.extra_amount) > 0 ? { amount: Number(inv.extra_amount), reason: inv.extra_reason ?? "" } : null,
    });
    if (!s.note) return;
    const { error } = await supabase.rpc("suggest_invoice_split", { p_invoice_id: id, p_split: s.split, p_note: s.note, p_extra_account: s.extraAccount });
    if (error) console.error("Bill not split by trade:", error.message);
  } catch (e) {
    console.error("Bill not split by trade:", (e as Error).message);
  }
}
