// Sign-in activity check-ins (POST, any signed-in person) and "who's on now"
// for the owner's desktop alerts (GET, owner only). See components/Presence.tsx.
import { NextResponse, after, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { loadVisits, pageName } from "@/lib/activity";
import { emailOwnerSubVisit } from "@/lib/activity-email";

const none = () => new NextResponse(null, { status: 204 });

/** Only this site's own pages may check in (no other site can post here in your name). */
function sameSite(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin";
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!sameSite(req)) return new NextResponse("Forbidden", { status: 403 });
  let body: { path?: unknown; title?: unknown; seconds?: unknown };
  try {
    body = await req.json();
  } catch {
    return new NextResponse("Bad request", { status: 400 });
  }
  const path = typeof body.path === "string" && body.path.startsWith("/") ? body.path.slice(0, 300) : "/";
  const title = typeof body.title === "string" ? body.title.slice(0, 200) : null;
  const seconds = Number.isFinite(Number(body.seconds)) ? Math.max(0, Math.min(60, Math.round(Number(body.seconds)))) : 0;

  const supabase = await createClient();
  // Activity must never get in the way of using the app: failures are quiet.
  const { data, error } = await supabase.rpc("record_presence", { p_path: path, p_title: title, p_seconds: seconds });
  if (error || !data) return none();
  const r = (typeof data === "string" ? JSON.parse(data) : data) as { visit_id: string; is_new: boolean; role: string };
  if (r.is_new && r.role === "sub") {
    after(async () => {
      try {
        const { data: claimed } = await supabase.rpc("claim_visit_alert", { p_visit: r.visit_id });
        if (claimed === true) await emailOwnerSubVisit(r.visit_id, pageName({ title, path }));
      } catch {
        // an alert email is a nice-to-have
      }
    });
  }
  return none();
}

export async function GET() {
  const me = await getProfile();
  if (me?.role !== "owner") return new NextResponse("Not found", { status: 404 });
  const supabase = await createClient();
  try {
    const visits = await loadVisits(supabase, { onNowOnly: true });
    return NextResponse.json(
      { onNow: visits.map((v) => ({ id: v.id, name: v.name, role: v.role, page: v.current_page ? pageName({ title: v.current_page, path: "" }) : null })) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ onNow: [] }, { headers: { "cache-control": "no-store" } });
  }
}
