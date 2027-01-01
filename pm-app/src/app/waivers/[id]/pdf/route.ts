import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { WAIVER_COLUMNS, waiverPdf, type LienWaiver } from "@/lib/waivers";

/** One signed waiver as a PDF. Row-level security decides who may open it. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await getProfile()) || !/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("Not found", { status: 404 });
  const supabase = await createClient();
  const { data } = await supabase.from("lien_waivers").select(WAIVER_COLUMNS).eq("id", id).maybeSingle();
  if (!data) return new NextResponse("Not found", { status: 404 });
  const w = data as unknown as LienWaiver;
  return new NextResponse(new Uint8Array(waiverPdf(w)), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="Lien waiver ${w.signed_at.slice(0, 10)}.pdf"`,
      "Cache-Control": "no-cache, no-store",
    },
  });
}
