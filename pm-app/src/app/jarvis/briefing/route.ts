// Jarvis morning briefing (owner only): GET = today's briefing (made on first ask,
// then kept; ?fresh=1 makes a new one), POST {skipped} = it started playing (or was
// skipped), so no other device plays it again today.
import { NextResponse, type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { markPlayed, todaysBriefing } from "@/lib/jarvis/briefing";
import { voiceReady } from "@/lib/jarvis/voice";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

/** Only Job Manager's own pages may ask. */
function sameSite(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") !== "cross-site";
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}

/** At most a few fresh briefings an hour (each one is a paid Claude call). */
const fresh = new Map<string, number[]>();
function allowFresh(id: string): boolean {
  const now = Date.now();
  const recent = (fresh.get(id) ?? []).filter((t) => t > now - 3600_000);
  if (recent.length >= 4) return false;
  fresh.set(id, [...recent, now]);
  return true;
}

export async function GET(req: NextRequest) {
  if (!sameSite(req)) return reply({ error: "Forbidden" }, 403);
  const me = await getProfile();
  if (me?.role !== "owner") return reply({ error: "Not found" }, 404);
  if (process.env.PM_LOCAL !== "1") return reply({ error: "The briefing only runs on the online Job Manager." }, 501);
  const wantFresh = req.nextUrl.searchParams.get("fresh") === "1";
  if (wantFresh && !allowFresh(me.id)) return reply({ error: "That's enough fresh briefings for one hour, sir." }, 429);
  try {
    return reply({ ...(await todaysBriefing(me.id, { fresh: wantFresh })), voice: voiceReady() });
  } catch (e) {
    console.error("[jarvis] briefing failed", e);
    return reply({ error: "I couldn't put the briefing together just now." }, 502);
  }
}

export async function POST(req: NextRequest) {
  if (!sameSite(req)) return reply({ error: "Forbidden" }, 403);
  const me = await getProfile();
  if (me?.role !== "owner") return reply({ error: "Not found" }, 404);
  const body = (await req.json().catch(() => ({}))) as { skipped?: unknown };
  await markPlayed(me.id, body.skipped === true);
  return reply({ ok: true });
}
