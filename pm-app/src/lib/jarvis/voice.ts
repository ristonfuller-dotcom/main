// Jarvis's voice: ElevenLabs text-to-speech with the owner's own voice.
// Server settings (Railway > Variables), none of them in the code:
//   ELEVENLABS_API_KEY    turns the voice on
//   ELEVENLABS_VOICE_ID   the voice to use (from ElevenLabs > My Voices > the voice > ID)
//   ELEVENLABS_MODEL_ID   optional, default eleven_flash_v2_5 (quickest, half the price of
//                         eleven_multilingual_v2 / eleven_v3, which sound a little richer)
// Without them Jarvis falls back to the browser's own British voice.
import "server-only";

export const DEFAULT_VOICE_MODEL = "eleven_flash_v2_5";

export const voiceOn = () => Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID);

const VOICE_ID = /^[A-Za-z0-9]{10,40}$/;
const MODEL_ID = /^[a-z0-9_]{3,60}$/;

/** Ask ElevenLabs for the spoken text as an MP3 stream. */
export async function speak(text: string, signal?: AbortSignal): Promise<Response> {
  const key = process.env.ELEVENLABS_API_KEY;
  const voice = process.env.ELEVENLABS_VOICE_ID?.trim() ?? "";
  const modelEnv = process.env.ELEVENLABS_MODEL_ID?.trim();
  const model = modelEnv && MODEL_ID.test(modelEnv) ? modelEnv : DEFAULT_VOICE_MODEL;
  if (!key || !voice) throw new Error("Jarvis's voice is off. Add ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in Railway.");
  if (!VOICE_ID.test(voice)) throw new Error("ELEVENLABS_VOICE_ID doesn't look like a voice ID. Copy it again from ElevenLabs.");
  return fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: model }),
    signal,
  });
}

/** A plain-English reason when ElevenLabs says no. */
export function voiceError(status: number): string {
  if (status === 401) return "ElevenLabs didn't accept the API key. Check ELEVENLABS_API_KEY in Railway.";
  if (status === 404) return "ElevenLabs can't find that voice. Check ELEVENLABS_VOICE_ID, and that the voice is saved in My Voices.";
  if (status === 402 || status === 429) return "ElevenLabs is out of characters or busy. Check the plan on elevenlabs.io.";
  return `ElevenLabs had a problem (${status}).`;
}
