import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { csvLine, safeName } from "@/lib/draw-packet";
import { loadSigned, signedFilter } from "@/lib/signed-papers";
import { createClient } from "@/lib/supabase/server";
import { makeZip, type ZipEntry } from "@/lib/zip";

/** Every signed paper (or one job's, or one sub's) in one zip, with a list. */
export async function GET(req: Request) {
  const profile = await getProfile();
  if (profile?.role !== "owner" && profile?.role !== "crew") return new NextResponse("Not found", { status: 404 });
  const url = new URL(req.url);
  const f = signedFilter({ job: url.searchParams.get("job"), sub: url.searchParams.get("sub") });
  const supabase = await createClient();
  const [sections, { data: jobs }] = await Promise.all([loadSigned(supabase, f), supabase.from("projects").select("id, name")]);
  const jobName = new Map((jobs ?? []).map((j) => [j.id as string, j.name as string]));
  const list = [csvLine(["Job", "Type", "Who", "Paper", "Signed", "Signed by", "Amount", "Good or void", "Notes", "File"])];
  const entries: ZipEntry[] = [];
  for (const s of sections) {
    for (const p of s.papers) {
      const job = jobName.get(p.projectId) ?? "Job";
      let name = "";
      try {
        const file = await p.file();
        // The id's first letters keep two papers signed the same day apart, and match the list.
        name = `${safeName(job)}/${s.section}/${p.voidReason ? "Void/" : ""}${p.signedOn} ${safeName(p.who)} - ${safeName(p.title)} ${p.id.slice(0, 4)}.${file.ext}`;
        entries.push({ name, data: file.data });
      } catch {
        name = "FILE MISSING";
      }
      list.push(csvLine([job, s.section, p.who, p.title, p.signedOn, p.signedBy ?? "", p.amount ?? "", p.voidReason ? `Void: ${p.voidReason}` : "Good", p.note ?? "", name]));
    }
  }
  const zip = makeZip([{ name: "Signed papers list.csv", data: "\ufeff" + list.join("\r\n") }, ...entries]);
  const label = f.job ? safeName(jobName.get(f.job) ?? "job") : "all jobs";
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${`Signed papers - ${label}`.replace(/[^\w .()-]/g, "_")}.zip"`,
      "Cache-Control": "no-cache, no-store",
    },
  });
}
