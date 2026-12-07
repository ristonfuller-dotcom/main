import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { isLocalMode } from "@/lib/supabase/server";
import { todayLocal } from "@/lib/format";

/** Download everything (jobs, money, files) as one backup file. Owner only. */
export async function GET() {
  const profile = await getProfile();
  if (profile?.role !== "owner" || !isLocalMode()) return new NextResponse("Not found", { status: 404 });
  const { dumpBackup } = await import("@/lib/local/db");
  const blob = await dumpBackup();
  const day = todayLocal();
  return new NextResponse(blob.stream(), {
    headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="job-manager-backup-${day}.tar.gz"`,
    },
  });
}

/** Replace everything with an uploaded backup. Owner only; the old data is kept aside. */
export async function POST(req: Request) {
  // Behind a host like Railway, req.url can carry the internal address; use the public one.
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const base = process.env.APP_URL || (host ? `${req.headers.get("x-forwarded-proto") ?? "http"}://${host}` : req.url);
  const back = (q: string) => NextResponse.redirect(new URL(`/settings?${q}#backup`, base), 303);
  const profile = await getProfile();
  if (profile?.role !== "owner" || !isLocalMode()) return new NextResponse("Not found", { status: 404 });
  const fd = await req.formData();
  const file = fd.get("backup");
  if (fd.get("confirm") !== "on") return back(`error=${encodeURIComponent("Tick the box to confirm. This replaces everything in this app.")}`);
  if (!(file instanceof File) || file.size === 0) return back(`error=${encodeURIComponent("Choose the backup file first.")}`);
  try {
    const { restoreBackup } = await import("@/lib/local/db");
    await restoreBackup(file);
  } catch (e) {
    return back(`error=${encodeURIComponent((e as Error).message)}`);
  }
  // Ids changed with the data, so everyone signs in again.
  const res = NextResponse.redirect(new URL("/login?restored=1", base), 303);
  res.cookies.delete("pm_local_uid");
  return res;
}
