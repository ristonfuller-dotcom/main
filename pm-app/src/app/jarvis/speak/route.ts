// Jarvis's voice: POST {text} -> MP3 from ElevenLabs, streamed straight through.
// The ElevenLabs key never leaves the server.
import { json } from "@/lib/mcp/http";
import { allow } from "@/lib/mcp/rate-limit";
import { speak, voiceError, voiceOn } from "@/lib/jarvis/voice";
import { forSpeech } from "@/lib/jarvis/speech";
import { ownerOrError } from "../guard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_CHARS = 1500;

export async function POST(req: Request) {
  const who = await ownerOrError();
  if ("error" in who) return who.error;
  if (!voiceOn()) return json({ error: "Jarvis's voice is off. Add ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in Railway." }, 503);
  if (!allow(`jarvis-voice:${who.profile.id}`, 60, 60_000)) return json({ error: "Too much talking in one minute." }, 429);
  let body: { text?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request" }, 400);
  }
  const text = typeof body.text === "string" ? forSpeech(body.text).slice(0, MAX_CHARS) : "";
  if (!text) return json({ error: "Nothing to say." }, 400);
  try {
    const res = await speak(text, req.signal);
    if (!res.ok || !res.body) {
      console.error("[jarvis] ElevenLabs", res.status, (await res.text().catch(() => "")).slice(0, 300));
      return json({ error: voiceError(res.status) }, 502);
    }
    return new Response(res.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") return new Response(null, { status: 499 });
    console.error("[jarvis] voice failed", e);
    return json({ error: e instanceof Error ? e.message : "The voice failed." }, 502);
  }
}
