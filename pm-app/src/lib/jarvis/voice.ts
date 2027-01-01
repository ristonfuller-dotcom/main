// ElevenLabs: speech to text (what the owner said) and text to speech (Jarvis's
// answer, in the Jarvis voice the owner made). Keys stay on the server, in the
// ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID settings.
import "server-only";

const BASE = "https://api.elevenlabs.io/v1";
/** Most a spoken reply may be, in characters: about a minute of speech (also the cost cap per answer). */
export const MAX_SPOKEN_CHARS = 1000;
// ElevenLabs, roughly: speaking about 0.03 cents a character; listening is billed by length,
// about half a cent for a question of under 30 seconds. When money is held back for a question,
// listening counts as 10 cents: the biggest recording the server takes (1.5 MB) is under 13
// minutes at 16 kbps or more, about 9 cents at $0.40 an hour.
export const SPEAK_CENTS_PER_CHAR = 0.03;
export const LISTEN_CENTS = 0.5;
export const MAX_LISTEN_CENTS = 10;
/** Listening to a recording this long: $0.40 an hour, and never less than a question. */
export const listenCents = (seconds: number) => Math.max(LISTEN_CENTS, (seconds / 3600) * 40);

/** At most max characters, cut at the end of a sentence when one ends in the second half. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  let end = -1;
  for (const m of cut.matchAll(/[.!?](?=\s|$)/g)) end = m.index;
  return end >= max / 2 ? cut.slice(0, end + 1) : cut.trimEnd();
}

export class VoiceError extends Error {}

export function voiceReady(): boolean {
  return Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID);
}

function key(): string {
  const k = process.env.ELEVENLABS_API_KEY;
  if (!k) throw new VoiceError("Jarvis's voice isn't set up: add ELEVENLABS_API_KEY in the server settings.");
  return k;
}

async function failure(res: Response, what: string): Promise<VoiceError> {
  const detail = (await res.text().catch(() => "")).slice(0, 300);
  console.error(`[jarvis] ElevenLabs ${what} failed`, res.status, detail);
  // Out of credits comes as 402, or as 401 like a bad key: only the code inside tells them apart.
  if (res.status === 402 || /quota_exceeded|insufficient_credits/.test(detail)) return new VoiceError("Jarvis is out of ElevenLabs voice credits. Add more at elevenlabs.io, or wait for the plan to renew.");
  if (res.status === 401) return new VoiceError("ElevenLabs didn't accept Jarvis's key. It may have been changed or deleted at elevenlabs.io.");
  if (res.status === 429) return new VoiceError("ElevenLabs is too busy right now. Try again in a minute.");
  return new VoiceError(`ElevenLabs couldn't do the ${what} (${res.status}).`);
}

/** What the owner said, as text. */
export async function transcribe(audio: Blob, fetcher: typeof fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append("model_id", process.env.ELEVENLABS_STT_MODEL || "scribe_v2");
  const ext = /mp4|m4a|aac/.test(audio.type) ? "m4a" : /ogg/.test(audio.type) ? "ogg" : /wav/.test(audio.type) ? "wav" : "webm";
  form.append("file", audio, `question.${ext}`);
  form.append("tag_audio_events", "false");
  const res = await fetcher(`${BASE}/speech-to-text`, { method: "POST", headers: { "xi-api-key": key() }, body: form });
  if (!res.ok) throw await failure(res, "listening");
  const json = (await res.json()) as { text?: unknown };
  return typeof json.text === "string" ? json.text.trim() : "";
}

/** ElevenLabs' quickest voice model: starts talking in about a tenth of a second, half the price. */
export const QUICK_MODEL = "eleven_flash_v2_5";

/**
 * Jarvis's answer spoken in the Jarvis voice, as MP3 bytes. quick uses the fast voice model
 * (ELEVENLABS_FAST_MODEL_ID, or "off" to always use the usual one); if ElevenLabs won't take
 * it for this voice, the usual model says it instead.
 */
export async function speak(text: string, fetcher: typeof fetch = fetch, opts: { quick?: boolean } = {}): Promise<ArrayBuffer> {
  const voice = process.env.ELEVENLABS_VOICE_ID;
  if (!voice) throw new VoiceError("Jarvis's voice isn't set up: add ELEVENLABS_VOICE_ID in the server settings.");
  const say = (extra: Record<string, unknown>) =>
    fetcher(`${BASE}/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": key(), "content-type": "application/json", accept: "audio/mpeg" },
      body: JSON.stringify({ text: clip(text, MAX_SPOKEN_CHARS), ...extra }),
    });
  const usual = process.env.ELEVENLABS_MODEL_ID ? { model_id: process.env.ELEVENLABS_MODEL_ID } : {};
  const quickId = process.env.ELEVENLABS_FAST_MODEL_ID || QUICK_MODEL;
  const quick = Boolean(opts.quick) && quickId !== "off";
  let res = await say(quick ? { model_id: quickId } : usual);
  if (quick && (res.status === 400 || res.status === 403 || res.status === 422)) res = await say(usual);
  if (!res.ok) throw await failure(res, "speaking");
  return res.arrayBuffer();
}
