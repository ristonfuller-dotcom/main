import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { WAIVER_TEXT, csvLine, drawBackup, drawSheet, safeName, subPaperwork, type Draw } from "@/lib/draw-packet";
import { readStoredFile } from "@/lib/files";
import { waiverHtml, type LienWaiver } from "@/lib/waivers";
import { createClient } from "@/lib/supabase/server";
import { makeZip, type ZipEntry } from "@/lib/zip";

/** One zip with the draw summary, the backup list, and every invoice, waiver and insurance PDF. */
export async function GET(_req: Request, { params }: { params: Promise<{ drawId: string }> }) {
  const profile = await getProfile();
  if (profile?.role !== "owner" && profile?.role !== "crew") return new NextResponse("Not found", { status: 404 });
  const { drawId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(drawId)) return new NextResponse("Not found", { status: 404 });
  const supabase = await createClient();
  const { data: draw } = await supabase.from("draws").select("*").eq("id", drawId).maybeSingle();
  if (!draw) return new NextResponse("Not found", { status: 404 });
  const { data: project } = await supabase.from("projects").select("name").eq("id", draw.project_id as string).maybeSingle();

  const sheet = await drawSheet(supabase, draw.project_id as string, draw as Draw);
  const backup = await drawBackup(supabase, draw.project_id as string, sheet.from, sheet.to);
  const subs = await subPaperwork(supabase, backup.items.map((i) => i.sub_id).filter((s): s is string => !!s));
  const t = sheet.total;

  const summary = [
    csvLine([`Draw #${draw.number}`, project?.name ?? ""]),
    csvLine(["Draw date", draw.draw_date]),
    csvLine(["Costs after", sheet.from ?? "(start of job)"]),
    csvLine(["Costs through", sheet.to]),
    "",
    csvLine(["Budget line", "Budget", "Previous draws", "This draw", "Drawn to date", "Percent", "Balance"]),
    ...sheet.rows.map((r) =>
      csvLine([r.label, r.budget, r.previous, r.current, r.toDate, r.budget > 0 ? Math.round((r.toDate / r.budget) * 100) : "", r.balance]),
    ),
    csvLine(["Total", t("budget"), t("previous"), t("current"), t("toDate"), t("budget") > 0 ? Math.round((t("toDate") / t("budget")) * 100) : "", t("balance")]),
    "",
    csvLine(["This draw", t("current")]),
    csvLine([`Retainage (${Number(draw.retainage_pct)}%)`, -sheet.retainage]),
    csvLine(["Amount requested", sheet.requested]),
  ].join("\r\n");

  const entries: ZipEntry[] = [];
  const missing: string[] = [];
  const backupRows = [csvLine(["Date", "Vendor", "Invoice #", "Category", "Description", "Amount", "Lien waiver", "Files in this zip"])];
  let n = 0;
  for (const i of backup.items) {
    n++;
    const prefix = `${String(n).padStart(3, "0")} ${i.entry_date ?? ""} ${safeName(i.vendor ?? "Cost")}`.trim();
    const names: string[] = [];
    for (const d of i.docs) {
      if (d.href) {
        // Signed in the portal: add it as a page that opens in any browser and prints.
        const { data: w } = await supabase.from("lien_waivers").select("*").eq("id", d.id).maybeSingle();
        if (!w) continue;
        const name = `Backup/${prefix} - Lien waiver - ${safeName(d.file_name)}.html`;
        entries.push({ name, data: waiverHtml(w as LienWaiver) });
        names.push(name.slice("Backup/".length));
        continue;
      }
      const { data: doc } = await supabase.from("documents").select("storage_path").eq("id", d.id).maybeSingle();
      if (!doc) continue;
      try {
        const bytes = await readStoredFile(supabase, doc.storage_path as string);
        const name = `Backup/${prefix} - ${d.doc_kind === "waiver" ? "Lien waiver - " : ""}${safeName(d.file_name)}`;
        entries.push({ name, data: bytes });
        names.push(name.slice("Backup/".length));
      } catch {
        missing.push(d.file_name);
      }
    }
    backupRows.push(
      csvLine([i.entry_date ?? "", i.vendor ?? "", i.invoice_no ?? "", i.category ?? "", i.description ?? "", i.amount, i.sub_invoice_id ? WAIVER_TEXT[i.waiver_status ?? "none"] : "", names.join("; ")]),
    );
  }
  backupRows.push(csvLine(["", "", "", "", "Total", backup.total, "", ""]));

  for (const s of subs) {
    if (!s.insurance) continue;
    const { data: doc } = await supabase.from("documents").select("storage_path").eq("id", s.insurance.id).maybeSingle();
    if (!doc) continue;
    try {
      entries.push({ name: `Sub insurance/${safeName(s.name)} - ${safeName(s.insurance.file_name)}`, data: await readStoredFile(supabase, doc.storage_path as string) });
    } catch {
      missing.push(s.insurance.file_name);
    }
  }

  const front: ZipEntry[] = [
    { name: "1 Draw summary.csv", data: "﻿" + summary },
    { name: "2 Backup list.csv", data: "﻿" + backupRows.join("\r\n") },
  ];
  if (missing.length) front.push({ name: "Files that could not be added.txt", data: missing.join("\r\n") });

  const zip = makeZip([...front, ...entries]);
  const fname = `Draw ${draw.number} - ${safeName(project?.name ?? "job")}.zip`.replace(/[^\w .()-]/g, "_");
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fname}"`,
      "Cache-Control": "no-cache, no-store",
    },
  });
}
