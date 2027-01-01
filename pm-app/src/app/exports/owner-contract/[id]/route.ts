import { NextResponse } from "next/server";
import { ownerContractPdf, pdfName, pdfResponse } from "@/lib/contract-pdf";
import { loadOwnerContract } from "@/lib/owner-contract";
import type { OwnerContract } from "@/lib/owner-portal";
import { createClient } from "@/lib/supabase/server";

/** An owner contract as a PDF, for staff and for that job's owner. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data } = /^[0-9a-f-]{36}$/i.test(id) ? await supabase.from("owner_contracts").select("*").eq("id", id).maybeSingle() : { data: null };
  const v = data ? await loadOwnerContract(supabase, data as OwnerContract) : null;
  if (!v) return new NextResponse("Not found", { status: 404 });
  return pdfResponse(ownerContractPdf(v), pdfName("Contract", v.doc.job?.name));
}
