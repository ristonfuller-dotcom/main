// Talk to Jarvis (owner only). The page sends either a short recording (audio) or a
// typed question (text). Jarvis works out the question, looks it up in Job Manager
// with read-only tools, and answers: full text for the screen and, in the Jarvis
// voice, a short spoken version. Dollar amounts are only spoken if the owner asked
// about money (lib/jarvis/money.ts). Limits: lib/jarvis/limits.ts.
import { NextResponse, type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { askJarvis, JarvisError } from "@/lib/jarvis/brain";
import { speakableAnswer } from "@/lib/jarvis/money";
import { claimQuestion, finishQuestion } from "@/lib/jarvis/limits";
import { MAX_SPOKEN_CHARS, speak, transcribe, voiceReady, VoiceError } from "@/lib/jarvis/voice";
import { requestOrigin } from "@/lib/origin";
import { publicUrl } from "@/lib/notify";

export const maxDuration = 60;

/** A 30-second recording is well under this; anything bigger isn't a question. */
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const MAX_TEXT = 500;
// ElevenLabs, roughly: speaking about 0.03 cents a character, listening about half a cent a question.
const SPEAK_CENTS_PER_CHAR = 0.03;
const LISTEN_CENTS = 0.5;

const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** Only Job Manager's own pages may ask (no other site can ask in your name). */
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
  if (!sameSite(req)) return fail(403, "Forbidden");
  const me = await getProfile();
  if (me?.role !== "owner") return fail(404, "Not found");
  if (!process.env.ANTHROPIC_API_KEY) return fail(503, "Jarvis isn't set up yet: ANTHROPIC_API_KEY is missing in the server settings.");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail(400, "That didn't come through. Try again.");
  }
  const audio = form.get("audio");
  const typed = typeof form.get("text") === "string" ? String(form.get("text")).trim().slice(0, MAX_TEXT) : "";
  const hasAudio = audio instanceof Blob && audio.size > 0;
  if (!hasAudio && !typed) return fail(400, "Ask a question first.");
  if (hasAudio && (audio as Blob).size > MAX_AUDIO_BYTES) return fail(413, "That recording is too long. Keep questions under 30 seconds.");
  if (hasAudio && !voiceReady()) return fail(503, "Jarvis can't listen yet: the ElevenLabs settings are missing. Type the question instead.");

  const claim = await claimQuestion(me.id, hasAudio ? "voice" : "typed");
  if (!claim.ok) return fail(429, claim.reason);

  const started = Date.now();
  let question = typed;
  let cost = 0;
  try {
    if (hasAudio) {
      question = (await transcribe(audio as Blob)).slice(0, MAX_TEXT);
      cost += LISTEN_CENTS;
      if (!question) {
        await finishQuestion(claim.id, { status: "failed", error: "heard nothing", costCents: cost, ms: Date.now() - started });
        return fail(422, "I didn't catch that. Try again a little closer to the mic.");
      }
    }
    const origin = publicUrl(await requestOrigin());
    const answer = await askJarvis(question, { userId: me.id, origin, who: me.full_name ?? me.email ?? undefined });
    cost += answer.costCents;
    const spoken = speakableAnswer(answer.spoken, question).slice(0, MAX_SPOKEN_CHARS);

    let audioOut: string | null = null;
    let voiceError: string | null = null;
    if (voiceReady() && spoken) {
      try {
        audioOut = Buffer.from(await speak(spoken)).toString("base64");
        cost += spoken.length * SPEAK_CENTS_PER_CHAR;
      } catch (e) {
        voiceError = e instanceof VoiceError ? e.message : "Jarvis's voice didn't come through.";
      }
    } else if (!voiceReady()) {
      voiceError = "Jarvis's voice isn't set up yet, so the answer is on screen only.";
    }

    await finishQuestion(claim.id, {
      question,
      answer: answer.screen,
      spoken,
      tools: answer.tools,
      status: "answered",
      costCents: cost,
      ms: Date.now() - started,
    });
    return NextResponse.json(
      { question, screen: answer.screen, spoken, audio: audioOut, voiceError },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    // Claude calls made before the failure are still paid for.
    if (e instanceof JarvisError) cost += e.costCents;
    const known = e instanceof JarvisError || e instanceof VoiceError;
    if (!known) console.error("[jarvis] failed", e);
    const message = known ? (e as Error).message : "Jarvis hit a problem. Try again.";
    await finishQuestion(claim.id, { question, status: "failed", error: known ? message : String((e as Error)?.message ?? e), costCents: cost, ms: Date.now() - started });
    return fail(502, message);
  }
}
