// The morning greeting in Jarvis's live voice: one new line a day (lib/jarvis/morning.ts),
// the same on every device that day. The words come in the x-jarvis-line header, for the
// caption. Counted against Jarvis's daily limit and monthly cap like a question. When the
// voice isn't available the line is still sent with the reason, and the page shows both.
import { type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { alaskaClock } from "@/lib/jarvis/briefing-text";
import { greetingToday, recentGreetings } from "@/lib/jarvis/context";
import { gather } from "@/lib/jarvis/gather";
import { claimQuestion, finishQuestion } from "@/lib/jarvis/limits";
import { partOfDay } from "@/lib/jarvis/intros";
import { morningLine, suitsHour } from "@/lib/jarvis/morning";
import { SPEAK_CENTS_PER_CHAR, speak, voiceReady, VoiceError } from "@/lib/jarvis/voice";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Made = { line: string; mp3: Buffer | null; why?: string };
const NO_VOICE = "Jarvis's voice didn't come through.";
const cache = new Map<string, Promise<Made>>();
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

async function make(userId: string, hour: number): Promise<Made> {
  // Already greeted today, before a restart: the same line again.
  const earlier = await greetingToday(userId);
  const line = earlier && suitsHour(earlier.text, hour) ? earlier : morningLine(await gather(userId), await recentGreetings(userId));
  if (!voiceReady()) return { line: line.text, mp3: null, why: "Jarvis's voice isn't set up yet." };
  const claim = await claimQuestion(userId, "briefing");
  if (!claim.ok) return { line: line.text, mp3: null, why: claim.reason };
  const started = Date.now();
  const done = { question: "Morning greeting", answer: line.id, spoken: line.text };
  try {
    const mp3 = Buffer.from(await speak(line.text));
    await finishQuestion(claim.id, { ...done, status: "answered", costCents: line.text.length * SPEAK_CENTS_PER_CHAR, ms: Date.now() - started });
    return { line: line.text, mp3 };
  } catch (e) {
    console.error("[jarvis] greeting voice failed", (e as Error)?.message);
    await finishQuestion(claim.id, { ...done, status: "failed", error: String((e as Error)?.message ?? e), costCents: 0, ms: Date.now() - started });
    return { line: line.text, mp3: null, why: e instanceof VoiceError ? e.message : NO_VOICE };
  }
}

export async function GET(req: NextRequest) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Forbidden");
  const me = await getProfile();
  if (me?.role !== "owner") return fail(404, "Not found");
  const { day, hour } = alaskaClock();
  const key = `${me.id}:${partOfDay(hour)}:${day}`;
  let job = cache.get(key);
  if (!job) {
    job = make(me.id, hour);
    cache.set(key, job);
    for (const k of cache.keys()) if (!k.endsWith(`:${day}`)) cache.delete(k);
  }
  try {
    const { line, mp3, why } = await job;
    const headers = { "cache-control": "no-store", "x-jarvis-line": encodeURIComponent(line) };
    if (mp3) return new Response(new Uint8Array(mp3), { headers: { ...headers, "content-type": "audio/mpeg" } });
    cache.delete(key); // the voice may be back next time
    return Response.json({ error: why ?? NO_VOICE }, { status: 503, headers });
  } catch (e) {
    cache.delete(key);
    console.error("[jarvis] greeting failed", e);
    return fail(502, "Jarvis's greeting didn't come through.");
  }
}
