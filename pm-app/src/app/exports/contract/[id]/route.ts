import { NextResponse } from "next/server";
import { loadContract } from "@/lib/contract";
import { pdfName, pdfResponse, subcontractPdf } from "@/lib/contract-pdf";
import { createClient } from "@/lib/supabase/server";

/** A subcontract as a PDF, for staff and for the sub it's with. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const c = /^[0-9a-f-]{36}$/i.test(id) ? await loadContract(await createClient(), id) : null;
  if (!c) return new NextResponse("Not found", { status: 404 });
  return pdfResponse(subcontractPdf(c), pdfName("Subcontract", c.doc.title, c.doc.sub?.name));
}
