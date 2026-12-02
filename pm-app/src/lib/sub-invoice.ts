import "server-only";
import { num, text } from "./form";
import { attachToSubInvoice, pickedFile } from "./files";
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
  try {
    file = pickedFile(fd);
    waiver = pickedFile(fd, "waiver");
  } catch (e) {
    return (e as Error).message;
  }
  const contractId = text(fd, "subcontract_id");
  if (!contractId) return "Pick the job and contract this invoice is for.";
  const { data: id, error } = await supabase.rpc("submit_sub_invoice", {
    p_subcontract_id: contractId,
    p_invoice_no: text(fd, "invoice_no") ?? "",
    p_invoice_date: text(fd, "invoice_date"),
    p_amount: num(fd, "amount"),
    p_description: text(fd, "description") ?? "",
    p_due_date: text(fd, "due_date"),
    p_period_from: text(fd, "period_from"),
    p_period_to: text(fd, "period_to"),
  });
  if (error) return error.message;
  if (!file && !waiver) return null;
  const { data: inv } = await supabase.from("sub_invoices").select("id, project_id").eq("id", id as string).maybeSingle();
  try {
    if (!inv) throw new Error("invoice not found");
    if (file) await attachToSubInvoice(supabase, file, inv as { id: string; project_id: string });
    if (waiver) await attachToSubInvoice(supabase, waiver, inv as { id: string; project_id: string }, "waiver");
  } catch (e) {
    return `The invoice was sent, but a file didn't attach (${(e as Error).message}).`;
  }
  return null;
}
