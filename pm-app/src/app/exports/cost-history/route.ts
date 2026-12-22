import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { toCsv } from "@/lib/qbo";
import { createClient } from "@/lib/supabase/server";
import { loadHistory } from "@/lib/cost-history-load";
import { dollarsPerSf, pickJobs, tradeRows, type JobSummary } from "@/lib/cost-history";
import { JOB_COST_TYPES, TYPE_LABEL } from "@/lib/cost-groups";
import { todayLocal } from "@/lib/format";

/** Cost history as a spreadsheet: one row per job and cost type or trade, with $ and $/sf. Same filters as the page. */
export async function GET(req: Request) {
  const profile = await getProfile();
  if (profile?.role !== "owner" && profile?.role !== "crew") return new NextResponse("Not found", { status: 404 });
  const sp = new URL(req.url).searchParams;
  const supabase = await createClient();
  const { all } = await loadHistory(supabase, { expected: sp.get("expected") === "1" });
  const jobs = pickJobs(all, sp.get("type")?.trim() ?? "", sp.getAll("jobs"));
  const line = (j: JobSummary, kind: string, section: string, name: string, amount: number) => [
    j.name,
    j.buildingType,
    j.status,
    j.squareFeet ?? "",
    kind,
    section,
    name,
    amount.toFixed(2),
    j.squareFeet ? (dollarsPerSf(amount, j.squareFeet) ?? 0).toFixed(2) : "",
  ];
  const trades = tradeRows(jobs);
  const rows: unknown[][] = [["Job", "Building type", "Status", "Sq ft", "Kind", "Section", "Name", "Dollars", "$/sf"]];
  for (const j of jobs) {
    for (const g of JOB_COST_TYPES) if (j.byType[g]) rows.push(line(j, "Cost type", "", TYPE_LABEL[g], j.byType[g]));
    rows.push(line(j, "Cost type", "", "Build cost, all-in", j.buildCost));
    if (j.notJobCost) rows.push(line(j, "Left out", "", TYPE_LABEL.not_job_cost, j.notJobCost));
    for (const t of trades) {
      const v = t.perJob.get(j.id);
      if (v) rows.push(line(j, "Trade", t.section, t.trade, v));
    }
  }
  return new NextResponse(toCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="cost-history-${todayLocal()}.csv"`,
    },
  });
}
