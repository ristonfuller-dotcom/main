// Talk to Jarvis (owner only). The page sends either a short recording (audio) or a
// typed question (text). Jarvis works out the question, looks it up in Job Manager,
// may add, finish or move Today list items when told to, and answers: full text for the screen and, in the Jarvis
// voice, a spoken version with the figures in it (the owner's decision, Dec 19 2026).
// Limits: lib/jarvis/limits.ts.
import { NextResponse, type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { askJarvis, isStatusReport, JarvisError, type JarvisAnswer } from "@/lib/jarvis/brain";
import { recentlySaid, recentSignoffs, recentTalk, recentWins, snapshot, WEATHER_TOOL, weatherIfAsked } from "@/lib/jarvis/context";
import type { JarvisEvent } from "@/lib/jarvis/events";
import { gather } from "@/lib/jarvis/gather";
import { ENTRANCES, freshLine, introduction } from "@/lib/jarvis/intros";
import { claimQuestion, finishQuestion } from "@/lib/jarvis/limits";
import { quickReply } from "@/lib/jarvis/persona";
import { buildReport, hasSevereAlert, moodOf, type Mood } from "@/lib/jarvis/report";
import { statusReport } from "@/lib/jarvis/status";
import { clip, LISTEN_CENTS, MAX_SPOKEN_CHARS, SPEAK_CENTS_PER_CHAR, speak, transcribe, voiceReady, VoiceError } from "@/lib/jarvis/voice";
import { requestOrigin } from "@/lib/origin";
import { publicUrl } from "@/lib/notify";

// A weekly update takes a few rounds of lookups and a minute of speech.
export const maxDuration = 120;

/**
 * A 30-second recording is well under this (about 1 MB even at 256 kbps); anything bigger
 * isn't a question. It also bounds what listening can cost (MAX_LISTEN_CENTS in voice.ts).
 */
const MAX_AUDIO_BYTES = 1.5 * 1024 * 1024;
const MAX_TEXT = 500;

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

  const job = { me, audio: hasAudio ? (audio as Blob) : null, typed, claimId: claim.id, origin: publicUrl(await requestOrigin()) };

  // Pages that can take it get the answer in pieces, one JSON object a line: what was heard,
  // then the voice as soon as it's ready, then the full answer. Others get it all at the end.
  if ((req.headers.get("accept") ?? "").includes("application/x-ndjson")) {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(out) {
        // The page may have been left: the answer is still finished, so its cost is recorded.
        const emit = (e: JarvisEvent) => {
          try {
            out.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
          } catch {}
        };
        await answer(job, emit);
        try {
          out.close();
        } catch {}
      },
    });
    // no-transform: compression would hold the pieces back.
    return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
  }
  let voice: { audio: string | null } = { audio: null };
  let last: JarvisEvent | null = null;
  await answer(job, (e) => {
    if (e.type === "voice") voice = { audio: e.audio };
    last = e;
  });
  const end = last as JarvisEvent | null;
  if (end?.type !== "done") return fail(end?.type === "error" ? end.status : 502, end?.type === "error" ? end.error : "Jarvis hit a problem. Try again.");
  return NextResponse.json({ ...end, audio: end.audio ?? voice.audio }, { headers: { "cache-control": "no-store" } });
}

type Job = { me: { id: string; full_name?: string | null; email?: string | null }; audio: Blob | null; typed: string; claimId: string; origin: string };

/** Work out one answer, telling the page each piece as it's ready. Ends with "done" or "error". Never throws. */
async function answer({ me, audio, typed, claimId, origin }: Job, emit: (e: JarvisEvent) => void): Promise<void> {
  const started = Date.now();
  const ctx = { userId: me.id, origin, who: me.full_name ?? me.email ?? undefined };
  let question = typed;
  let cost = 0;
  const finish = (r: Omit<Parameters<typeof finishQuestion>[1], "costCents" | "ms">) => finishQuestion(claimId, { ...r, costCents: cost, ms: Date.now() - started });

  /** Say it in the Jarvis voice. A voice problem never loses the answer. */
  const say = async (spoken: string, quick: boolean): Promise<{ audio: string | null; voiceError: string | null }> => {
    if (!spoken) return { audio: null, voiceError: null };
    if (!voiceReady()) return { audio: null, voiceError: "Jarvis's voice isn't set up yet, so the answer is on screen only." };
    try {
      const mp3 = Buffer.from(await speak(spoken, fetch, { quick })).toString("base64");
      cost += spoken.length * SPEAK_CENTS_PER_CHAR;
      return { audio: mp3, voiceError: null };
    } catch (e) {
      return { audio: null, voiceError: e instanceof VoiceError ? e.message : "Jarvis's voice didn't come through." };
    }
  };

  // Voice for the first words, started while the screen part is still being written.
  let early: { text: string; voice: ReturnType<typeof say> } | null = null;
  try {
    // Today's facts and the last few questions are read while the recording is being turned into words.
    const ready = Promise.all([snapshot(ctx).catch(() => ""), recentTalk(me.id).catch(() => [])]);
    if (audio) {
      question = (await transcribe(audio)).slice(0, MAX_TEXT);
      cost += LISTEN_CENTS;
      if (!question) {
        await finish({ status: "failed", error: "heard nothing" });
        return emit({ type: "error", status: 422, error: "I didn't catch that. Try again a little closer to the mic." });
      }
      emit({ type: "heard", question });
    }

    // "Thank you", "stand by", "good morning": no thinking needed.
    const quick = quickReply(question);
    if (quick) {
      // "Hello", "I'm back", "introduce yourself": his entrance, with today's real facts in it.
      if (quick.intro) {
        const [g, said] = await Promise.all([gather(me.id), recentlySaid(me.id).catch(() => [])]);
        quick.spoken = clip(introduction(quick.intro, g, said), MAX_SPOKEN_CHARS);
      }
      const v = await say(quick.spoken, true);
      await finish({ question, answer: quick.spoken, spoken: quick.spoken, status: "answered" });
      return emit({ type: "done", question, screen: quick.spoken, spoken: quick.spoken, did: [], open: null, mood: null, briefing: quick.briefing === true, ...v });
    }

    let a: JarvisAnswer & { mood?: Mood };
    if (isStatusReport(question)) {
      const [g, wins, signoffs, said] = await Promise.all([gather(me.id), recentWins(me.id).catch(() => []), recentSignoffs(me.id).catch(() => []), recentlySaid(me.id).catch(() => [])]);
      const report = buildReport(g, wins);
      a = await statusReport(g.facts.clock.day, report, moodOf(report, hasSevereAlert(g.facts.weather)), signoffs, undefined, freshLine(ENTRANCES, said));
    } else {
      const [[today, history], weather] = await Promise.all([ready, weatherIfAsked(question, ctx)]);
      a = await askJarvis(question, ctx, undefined, {
        snapshot: [today, weather].filter(Boolean).join("\n"),
        history,
        tools: [WEATHER_TOOL],
        onSpoken: (text) => {
          const voice = say(text, true);
          early = { text, voice };
          void voice.then((v) => {
            if (v.audio) emit({ type: "voice", question, spoken: text, audio: v.audio });
          });
        },
      });
    }
    cost += a.costCents;
    const spoken = clip(a.spoken, MAX_SPOKEN_CHARS);
    const first = early as { text: string; voice: ReturnType<typeof say> } | null;
    const sent = first?.text === spoken ? await first.voice : null;
    // The status report gets the usual, richer voice; it's the show.
    const v = sent ?? (await say(spoken, !a.mood));

    await finish({ question, answer: [...a.did, a.screen].join("\n"), spoken, tools: a.tools, status: "answered" });
    // Audio already sent with "voice" isn't sent twice.
    emit({ type: "done", question, screen: a.screen, spoken, did: a.did, open: a.open, mood: a.mood ?? null, briefing: false, audio: sent ? null : v.audio, voiceError: v.voiceError });
  } catch (e) {
    // Claude calls made before the failure are still paid for, and so is a voice already started.
    if (e instanceof JarvisError) cost += e.costCents;
    await (early as { voice: ReturnType<typeof say> } | null)?.voice;
    const known = e instanceof JarvisError || e instanceof VoiceError;
    if (!known) console.error("[jarvis] failed", e);
    const message = known ? (e as Error).message : "Jarvis hit a problem. Try again.";
    await finish({ question, status: "failed", error: known ? message : String((e as Error)?.message ?? e) });
    emit({ type: "error", status: 502, error: message });
  }
}
