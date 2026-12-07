import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { invoicesCsv } from "@/lib/qbo";
import { gatherInvoices } from "@/lib/qbo-sync";
import { createClient } from "@/lib/supabase/server";
import { todayLocal } from "@/lib/format";

/** CSV for QuickBooks Online's import screen. ?all=1 includes ones already sent. */
export async function GET(req: Request) {
  const profile = await getProfile();
  if (profile?.role !== "owner" && profile?.role !== "crew") return new NextResponse("Not found", { status: 404 });
  const supabase = await createClient();
  const all = new URL(req.url).searchParams.get("all") === "1";
  const { data: s } = await supabase.rpc("qbo_status");
  const st = (s ?? {}) as { expense_account?: string; income_item?: string };
  const rows = await gatherInvoices(supabase, !all);
  const csv = invoicesCsv(rows.map((r) => ({ ...r, item: st.income_item ?? "Construction" })));
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="quickbooks-invoices-${todayLocal()}.csv"`,
    },
  });
}
