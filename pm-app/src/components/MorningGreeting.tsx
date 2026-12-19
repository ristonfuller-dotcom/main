"use client";

import { useEffect, useState } from "react";
import { playAwakening } from "./awakening";
import { playAngelChoir, playCrystalShimmer, playDeepSpace } from "./ethereal";
import {
  GREET_DAY_KEY,
  GREET_OFF_KEY,
  GREET_SOUND_KEY,
  type GreetCounts,
  type GreetSound,
  alaskaDay,
  alaskaHour,
  greetingScript,
  soundFor,
} from "@/lib/greeting";

const SOUNDS: Record<GreetSound, ((ctx: BaseAudioContext) => number) | null> = {
  "deep-space": playDeepSpace,
  "angel-choir": playAngelChoir,
  crystal: playCrystalShimmer,
  awakening: playAwakening,
  none: null,
};

/** The sound picked in Settings on this device. */
export function savedSound(): GreetSound {
  try {
    return soundFor(window.localStorage.getItem(GREET_SOUND_KEY));
  } catch {
    return soundFor(null);
  }
}

/*
 * Jarvis: the first time the owner opens Job Manager each day (Alaska time), play a short
 * original "arrival" sound made right here in the browser (no recording, no movie clip),
 * then, once it has finished, Jarvis greets Mr. Fuller in the best British voice the browser has,
 * with today's real counts (bills to approve, waiting-on items due).
 * Browsers don't let a page make sound until you tap or click it once, so if sound is still
 * blocked the greeting waits for the first tap or key press, then plays.
 */

type Ctx = AudioContext;

function newContext(): Ctx | null {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return AC ? new AC() : null;
}

/**
 * The most polished British male voice on this computer. The "Natural" (neural) voices in
 * Microsoft Edge sound best; then Chrome's Google UK English Male; then Windows and Mac voices.
 */
const VOICE_PREFS: RegExp[] = [
  /Ryan.*Natural/i,
  /Thomas.*Natural/i,
  /Oliver.*Natural/i,
  /Alfie.*Natural/i,
  /Elliot.*Natural/i,
  /Noah.*Natural/i,
  /Ethan.*Natural/i,
  /Google UK English Male/i,
  /Daniel/i,
  /Arthur/i,
  /George/i,
  /Oliver/i,
  /Ryan/i,
  /Thomas/i,
];
export function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const gb = voices.filter((v) => /^en[-_]GB/i.test(v.lang));
  const en = voices.filter((v) => /^en/i.test(v.lang));
  for (const re of VOICE_PREFS) {
    const v = gb.find((x) => re.test(x.name)) ?? en.find((x) => re.test(x.name) && /UK|United Kingdom|British/i.test(x.name));
    if (v) return v;
  }
  for (const re of VOICE_PREFS) {
    const v = en.find((x) => re.test(x.name));
    if (v) return v;
  }
  return gb[0] ?? en[0] ?? null;
}

/** Speak the lines one after another, with a short butler's pause between them. */
export function say(lines: string[]) {
  const s = window.speechSynthesis;
  if (!s) return;
  s.cancel();
  const v = pickVoice();
  const natural = !!v && /Natural|Online/i.test(v.name);
  let i = 0;
  const next = () => {
    if (i >= lines.length) return;
    const u = new SpeechSynthesisUtterance(lines[i++]);
    if (v) u.voice = v;
    u.lang = v?.lang ?? "en-GB";
    u.volume = 1; // loudest the browser voice allows
    // Neural voices already sound right at normal speed; older ones sound better a touch slower and lower.
    u.rate = natural ? 0.98 : 0.9;
    u.pitch = natural ? 1 : 0.92;
    u.onend = () => window.setTimeout(next, 380);
    u.onerror = () => window.setTimeout(next, 380);
    s.speak(u);
  };
  next();
}

/** Play the whole greeting. Call it from a tap, or once the browser already allows sound. */
/** The owner's own uploaded greeting audio, fetched ahead of time so it starts instantly. */
const audioCache = new Map<string, Promise<ArrayBuffer>>();
export function preloadAudio(url: string) {
  if (!audioCache.has(url)) audioCache.set(url, fetch(url, { credentials: "same-origin" }).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error("missing")))));
  return audioCache.get(url)!;
}

/** Plays the uploaded file at full volume. False if it couldn't (then the built-in greeting plays). */
async function playOwnAudio(url: string, ctx: Ctx | null): Promise<boolean> {
  try {
    if (ctx) {
      if (ctx.state !== "running") await ctx.resume();
      const buf = await ctx.decodeAudioData((await preloadAudio(url)).slice(0));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
      src.onended = () => ctx.close().catch(() => {});
      return true;
    }
    const el = new Audio(url);
    el.volume = 1;
    await el.play();
    return true;
  } catch {
    return false;
  }
}

export async function playGreeting(lines: string[], sound: GreetSound = savedSound(), ctx: Ctx | null = newContext(), audioUrl: string | null = null) {
  if (audioUrl && (await playOwnAudio(audioUrl, ctx))) return;
  // Some phones only allow speech that starts during the tap itself, so start a silent line now.
  try {
    const s = window.speechSynthesis;
    if (s) {
      const warm = new SpeechSynthesisUtterance(" ");
      warm.volume = 0;
      s.speak(warm);
      s.getVoices();
    }
  } catch {}
  let wait = 0.3;
  const play = SOUNDS[sound];
  if (ctx && play) {
    try {
      if (ctx.state !== "running") await ctx.resume();
      wait = play(ctx); // the voice starts only once the sound has finished
      window.setTimeout(() => ctx.close().catch(() => {}), 16000);
    } catch {}
  }
  window.setTimeout(() => say(lines), wait * 1000);
}

/**
 * Just the arrival sound picked in Settings (used before the morning briefing).
 * Resolves when the sound has finished, so the voice can start right after.
 */
export async function playArrival(sound: GreetSound = savedSound()): Promise<void> {
  const ctx = newContext();
  const play = SOUNDS[sound];
  if (!ctx || !play) return;
  try {
    if (ctx.state !== "running") await ctx.resume();
    const wait = play(ctx);
    window.setTimeout(() => ctx.close().catch(() => {}), 16000);
    await new Promise((r) => window.setTimeout(r, wait * 1000));
  } catch {}
}

/** Mounted in the staff layout for owners only. */
export function MorningGreeting({ fullName, counts, audioUrl, briefingDue = false }: { fullName: string | null; counts: GreetCounts; audioUrl: string | null; briefingDue?: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  const { bills, waitingDue } = counts;

  useEffect(() => {
    // The morning briefing (Jarvis) takes the place of the short greeting when it's due.
    if (briefingDue) return;
    let store: Storage;
    try {
      store = window.localStorage;
      if (store.getItem(GREET_OFF_KEY) === "1") return;
      if (store.getItem(GREET_DAY_KEY) === alaskaDay()) return;
    } catch {
      return;
    }
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      cleanup();
      const lines = greetingScript(fullName, alaskaHour(), { bills, waitingDue });
      try {
        store.setItem(GREET_DAY_KEY, alaskaDay());
      } catch {}
      setShown(lines[0]);
      window.setTimeout(() => setShown(null), 16000);
      void playGreeting(lines, savedSound(), ctx, audioUrl);
    };
    const events = ["pointerdown", "keydown", "touchend"] as const;
    const cleanup = () => events.forEach((e) => window.removeEventListener(e, go, true));
    if (audioUrl) void preloadAudio(audioUrl).catch(() => {});
    const ctx = newContext();
    const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
    if (ctx && ctx.state === "running" && active) {
      go(); // this browser already allows sound here
    } else {
      events.forEach((e) => window.addEventListener(e, go, true)); // wait for the first tap or key press
    }
    // Some browsers fill the voice list late.
    window.speechSynthesis?.getVoices();
    return cleanup;
  }, [fullName, bills, waitingDue, audioUrl, briefingDue]);

  if (!shown) return null;
  return (
    <div className="jarvis-hello" role="status" aria-live="polite">
      <span className="jarvis-name">Jarvis</span> {shown}
    </div>
  );
}
