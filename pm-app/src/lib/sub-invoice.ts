import "server-only";
import { readBill, suggestSplit } from "./bill-reader";
import { tradesLeft, type SplitPart } from "./bill-split";
import { tradesNamed } from "./qbo-trades";
import { num, text } from "./form";
import { attachToSubInvoice, pickedFile } from "./files";
import { recordPaperWaiver } from "./waiver-files";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/**
 * Sends a sub invoice from a form (contract, number, date, amount, note, PDF).
 * Used by subs in their portal and by staff dropping in a PDF a sub emailed.
 * Returns an error message, or null when it worked.
 */
export async function submitInvoiceFromForm(supabase: DB, fd: FormData): Promise<string | null> {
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
  const contractId = text(fd, "subcontract_id");
  if (!contractId) return "Pick the job and contract this invoice is for.";
  // "Is any of this extra work?" A yes with no readable amount must not go through as a no.
  const extra = text(fd, "extra") === "yes" ? num(fd, "extra_amount", NaN) : 0;
  if (!Number.isFinite(extra) || extra < 0 || (text(fd, "extra") === "yes" && extra === 0)) return "Enter how much of this invoice is extra work.";
  const { data: id, error } = await supabase.rpc("submit_sub_invoice", {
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
  });
  if (error) return nextNumber(error.message, text(fd, "invoice_no") ?? "");
  await splitByTrade(supabase, id as string, file, text(fd, "description") ?? "");
  if (fd.get("is_final") === "on") {
    const { error: finalError } = await supabase.rpc("set_invoice_final", { p_invoice_id: id, p_final: true });
    if (finalError) return `The invoice was sent, but it isn't marked as the last one: ${finalError.message}`;
  }
  if (!file && !waiver && !extraFile) return null;
  const { data: inv } = await supabase.from("sub_invoices").select("id, project_id").eq("id", id as string).maybeSingle();
  try {
    if (!inv) throw new Error("invoice not found");
    if (file) await attachToSubInvoice(supabase, file, inv as { id: string; project_id: string });
    if (extraFile) await attachToSubInvoice(supabase, extraFile, inv as { id: string; project_id: string });
    const waiverError = waiver ? await recordPaperWaiver(supabase, waiver, inv as { id: string; project_id: string }, "conditional") : null;
    if (waiverError) throw new Error(waiverError);
  } catch (e) {
    return `The invoice was sent, but a file didn't attach (${(e as Error).message}).`;
  }
  return null;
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
