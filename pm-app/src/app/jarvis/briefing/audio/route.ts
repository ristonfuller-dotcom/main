// Today's morning briefing in the Jarvis voice (ElevenLabs), as one MP3. Made once a
// day and kept in memory, so Replay doesn't pay for it again. Counted against Jarvis's
// daily limit and monthly cap like a question.
import { createHash } from "crypto";
import { type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { todaysBriefing } from "@/lib/jarvis/briefing";
import { chunkForVoice } from "@/lib/jarvis/briefing-text";
import { claimQuestion, finishQuestion } from "@/lib/jarvis/limits";
import { speak, voiceReady, VoiceError, MAX_SPOKEN_CHARS } from "@/lib/jarvis/voice";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const SPEAK_CENTS_PER_CHAR = 0.03; // same estimate as Ask Jarvis
const MAX_SCRIPT_CHARS = 1600;
const cache = new Map<string, Promise<Buffer>>();

const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: NextRequest) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Forbidden");
  const me = await getProfile();
  if (me?.role !== "owner") return fail(404, "Not found");
  if (!voiceReady()) return fail(503, "Jarvis's voice isn't set up yet, so the briefing is on screen only.");
  const b = await todaysBriefing(me.id);
  const script = b.script.slice(0, MAX_SCRIPT_CHARS);
  const key = `${me.id}:${b.day}:${createHash("sha256").update(script).digest("hex").slice(0, 16)}`;
  let job = cache.get(key);
  if (!job) {
    const claim = await claimQuestion(me.id, "briefing");
    if (!claim.ok) return fail(429, claim.reason);
    const started = Date.now();
    job = (async () => {
      const parts: Buffer[] = [];
      let chars = 0;
      try {
        // One at a time, in order; MP3 pieces play back to back when joined.
        for (const piece of chunkForVoice(script, MAX_SPOKEN_CHARS)) {
          parts.push(Buffer.from(await speak(piece)));
          chars += piece.length;
        }
        await finishQuestion(claim.id, { question: "Morning briefing (voice)", spoken: script, status: "answered", costCents: chars * SPEAK_CENTS_PER_CHAR, ms: Date.now() - started });
        return Buffer.concat(parts);
      } catch (e) {
        await finishQuestion(claim.id, { question: "Morning briefing (voice)", status: "failed", error: String((e as Error)?.message ?? e), costCents: chars * SPEAK_CENTS_PER_CHAR, ms: Date.now() - started });
        throw e;
      }
    })();
    cache.set(key, job);
    // Keep only today's.
    for (const k of cache.keys()) if (!k.includes(`:${b.day}:`)) cache.delete(k);
  }
  try {
    const mp3 = await job;
    return new Response(new Uint8Array(mp3), { headers: { "content-type": "audio/mpeg", "cache-control": "private, max-age=3600" } });
  } catch (e) {
    cache.delete(key);
    return fail(502, e instanceof VoiceError ? e.message : "Jarvis's voice didn't come through.");
  }
}
