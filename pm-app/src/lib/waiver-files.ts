import "server-only";
import { attachToSubInvoice } from "./files";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

/** Save the newest upload of this kind on a bill, and give back its id. */
async function upload(supabase: DB, file: File, inv: { id: string; project_id: string }, kind: "waiver" | "supplier_waiver"): Promise<string> {
  await attachToSubInvoice(supabase, file, inv, kind);
  const { data } = await supabase.from("documents").select("id").eq("sub_invoice_id", inv.id).eq("doc_kind", kind).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) throw new Error("The file didn't save. Try again.");
  return data.id as string;
}

/** A waiver signed on paper: its file and its record together. Returns an error message, or null. */
export async function recordPaperWaiver(supabase: DB, file: File, inv: { id: string; project_id: string }, kind: "conditional" | "unconditional"): Promise<string | null> {
  try {
    const doc = await upload(supabase, file, inv, "waiver");
    const { error } = await supabase.rpc("record_paper_waiver", { p_invoice_id: inv.id, p_kind: kind, p_document_id: doc });
    return error?.message ?? null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The waiver from a sub's supplier. Returns an error message, or null. */
export async function recordSupplierWaiver(supabase: DB, file: File, id: string): Promise<string | null> {
  const { data: s } = await supabase.from("supplier_waivers").select("sub_invoice_id, project_id").eq("id", id).maybeSingle();
  if (!s) return "Supplier not found.";
  try {
    const doc = await upload(supabase, file, { id: s.sub_invoice_id as string, project_id: s.project_id as string }, "supplier_waiver");
    const { error } = await supabase.rpc("supplier_waiver_file", { p_id: id, p_document_id: doc });
    return error?.message ?? null;
  } catch (e) {
    return (e as Error).message;
  }
}
