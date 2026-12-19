// Jarvis morning briefing: GET = today's briefing (made on first ask, then kept;
// ?fresh=1 makes a new one), POST {skipped} = it started playing (or was skipped),
// so no other device plays it again today.
import { json } from "@/lib/mcp/http";
import { allow } from "@/lib/mcp/rate-limit";
import { markPlayed, todaysBriefing } from "@/lib/jarvis/briefing";
import { ownerOrError } from "../guard";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  const who = await ownerOrError();
  if ("error" in who) return who.error;
  if (process.env.PM_LOCAL !== "1") return json({ error: "The briefing only runs on the online Job Manager." }, 501);
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  if (fresh && !allow(`jarvis-brief:${who.profile.id}`, 6, 60 * 60 * 1000)) return json({ error: "That's enough fresh briefings for one hour, sir." }, 429);
  try {
    return json(await todaysBriefing(who.profile.id, { fresh }));
  } catch (e) {
    console.error("[jarvis] briefing failed", e);
    return json({ error: "I couldn't put the briefing together just now." }, 502);
  }
}

export async function POST(req: Request) {
  const who = await ownerOrError();
  if ("error" in who) return who.error;
  const body = (await req.json().catch(() => ({}))) as { skipped?: unknown };
  await markPlayed(who.profile.id, body.skipped === true);
  return json({ ok: true });
}
