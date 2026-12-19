"use client";

import { useEffect, useState } from "react";
import { playAwakening } from "./awakening";
import { playAngelChoir, playCrystalShimmer, playDeepSpace } from "./ethereal";
import {
  GREET_DAY_KEY,
  GREET_OFF_KEY,
  GREET_SOUND_KEY,
  type GreetSound,
  alaskaDay,
  alaskaHour,
  greetingLine,
  isMorning,
  openingTimeline,
  openingVolume,
  soundFor,
  volumeAt,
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
 * Jarvis: on a morning (4 AM to noon, Alaska time), the first time the owner opens Job Manager,
 * play the owner's opening music (or the built-in sound picked in Settings), and once it has
 * finished, Jarvis's morning voice: the owner's uploaded recording, or else "Good morning, Mr. Fuller."
 * in the best British voice the browser has.
 * At the evening shutdown the owner presses Good night and Jarvis says "Good night, Mr. Fuller."
 * Browsers don't let a page make sound until you tap or click it once, so if sound is still
 * blocked the morning greeting waits for the first click on the page (not on a form field).
 * "Already greeted today" is only marked once something actually starts playing.
 */

type Ctx = AudioContext;

function newContext(): Ctx | null {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  try {
    return AC ? new AC() : null;
  } catch {
    return null;
  }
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

/** The owner's own uploaded greeting audio, fetched ahead of time so it starts instantly. A failed fetch is forgotten so the next try fetches again. */
const audioCache = new Map<string, Promise<ArrayBuffer>>();
export function preloadAudio(url: string) {
  let p = audioCache.get(url);
  if (!p) {
    p = fetch(url, { credentials: "same-origin" }).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error("missing"))));
    p.catch(() => audioCache.delete(url));
    audioCache.set(url, p);
  }
  return p;
}

/** Whatever is playing right now, so a second play, Stop, or switching the greeting off can end it. */
let current: { stop: () => void } | null = null;

/** Stops the greeting that is playing, if any. */
export function stopGreeting() {
  current?.stop();
}

/** Waits (up to 3 seconds) for sound to be allowed; true once the audio context is running. */
async function awake(ctx: Ctx, resumed: Promise<unknown>): Promise<boolean> {
  if (ctx.state === "running") return true;
  await Promise.race([resumed.catch(() => {}), new Promise((r) => window.setTimeout(r, 3000))]);
  return (ctx.state as string) === "running";
}

/**
 * line: what the computer voice says. sound: the built-in sound.
 * audioUrl: the owner's opening music (plays first, in place of the built-in sound).
 * voiceUrl: the owner's recording of Jarvis's morning voice (plays in place of the computer voice).
 */
export type GreetingPlan = { line: string; sound: GreetSound; audioUrl?: string | null; voiceUrl?: string | null };

/** A play in progress: resolves true as soon as something is actually playing, false if nothing could. */
export type Playing = Promise<boolean> & { stop: () => void };

/**
 * Plays the opening (the owner's music, else the built-in sound), then the voice (the owner's
 * recording, else the computer voice saying the line). Call it from a click, or once the browser
 * already allows sound. Stops anything already playing. onEnd runs once when it has all
 * finished, failed, or been stopped.
 */
export function playGreeting(plan: GreetingPlan, opts: { ctx?: Ctx | null; onEnd?: () => void } = {}): Playing {
  stopGreeting();
  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const timers: number[] = [];
  const stoppers: (() => void)[] = [];
  // Resolves once the opening music has fully faded out, so the end of the voice doesn't cut it off.
  let musicDone: Promise<void> = Promise.resolve();
  let stopped = false;
  let settled = false;
  let spoke = false;
  let resolveStarted: (ok: boolean) => void = () => {};
  const started = new Promise<boolean>((r) => (resolveStarted = r));
  const settle = (ok: boolean) => {
    if (!settled) {
      settled = true;
      resolveStarted(ok);
    }
  };
  const voiceOnly = !plan.audioUrl && !plan.voiceUrl && !SOUNDS[plan.sound];
  const ctx = voiceOnly ? null : opts.ctx === undefined ? newContext() : opts.ctx;
  if (voiceOnly) opts.ctx?.close().catch(() => {});

  const finish = () => {
    if (stopped) return;
    stopped = true;
    timers.forEach((t) => window.clearTimeout(t));
    if (spoke) synth?.cancel(); // only speech this play started
    for (const s of stoppers) {
      try {
        s();
      } catch {}
    }
    ctx?.close().catch(() => {});
    if (current === me) current = null;
    settle(false);
    opts.onEnd?.();
  };
  const me = { stop: finish };
  current = me;
  const playing = Object.assign(started, { stop: finish });

  /** The computer voice says the line. */
  const speak = () => {
    if (stopped) return;
    // Speech ending, failing or hanging never cuts the opening music short: wait for it to finish fading.
    const done = () => void musicDone.then(finish);
    if (!synth) return done();
    synth.cancel();
    spoke = true;
    const v = pickVoice();
    const natural = !!v && /Natural|Online/i.test(v.name);
    const u = new SpeechSynthesisUtterance(plan.line);
    if (v) u.voice = v;
    u.lang = v?.lang ?? "en-GB";
    u.volume = 1; // loudest the browser voice allows
    // Neural voices already sound right at normal speed; older ones sound better a touch slower and lower.
    u.rate = natural ? 0.98 : 0.9;
    u.pitch = natural ? 1 : 0.92;
    u.onstart = () => settle(true);
    u.onend = done;
    u.onerror = done;
    synth.speak(u);
    // Some browsers never report the end of blocked speech: give up on it after 15 seconds, but let the music finish.
    timers.push(
      window.setTimeout(() => {
        if (stopped) return;
        synth.cancel();
        done();
      }, 15000),
    );
  };

  // Good night (voice only): speak right now, inside the click, so phones allow it.
  if (voiceOnly) {
    speak();
    return playing;
  }

  // These have to start during the click itself on some phones.
  const resumed = ctx && ctx.state !== "running" ? ctx.resume() : Promise.resolve();
  try {
    if (synth) {
      const warm = new SpeechSynthesisUtterance(" ");
      warm.volume = 0;
      synth.speak(warm);
      synth.getVoices();
    }
  } catch {}

  const sleep = (seconds: number) => new Promise<void>((r) => timers.push(window.setTimeout(r, seconds * 1000)));


  /**
   * Plays one uploaded file. False if it couldn't start.
   * A voice plays to its end. The opening music plays only its first 45 seconds, full volume for 20,
   * then a slow fade over the last 25, dipping to a quarter volume as the voice comes in (5 seconds into the
   * fade) while the music keeps fading underneath.
   */
  const playFile = async (url: string, opening = false): Promise<boolean> => {
    try {
      if (ctx) {
        if (!(await awake(ctx, resumed))) return false;
        const buf = await ctx.decodeAudioData((await preloadAudio(url)).slice(0));
        if (stopped) return false;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const gain = ctx.createGain();
        src.connect(gain);
        gain.connect(ctx.destination);
        const ended = new Promise<void>((r) => (src.onended = () => r()));
        stoppers.push(() => src.stop());
        if (!opening) {
          src.start();
          settle(true);
          await ended;
          return true;
        }
        const { length, voiceAt } = openingTimeline(buf.duration);
        const t0 = ctx.currentTime;
        const [[, first], ...rest] = openingVolume(buf.duration);
        gain.gain.setValueAtTime(first, t0);
        for (const [t, v] of rest) gain.gain.linearRampToValueAtTime(v, t0 + t);
        src.start(t0, 0, length);
        settle(true);
        musicDone = ended;
        await sleep(voiceAt);
        return true;
      }
      const el = new Audio(url);
      el.volume = 1;
      const ended = new Promise<void>((r) => {
        el.onended = () => r();
        el.onerror = () => r();
      });
      stoppers.push(() => el.pause());
      await el.play();
      if (stopped) return false;
      settle(true);
      if (!opening) {
        await ended;
        return true;
      }
      // No Web Audio: step the volume down by hand.
      const { length, voiceAt } = openingTimeline(el.duration);
      const volume = openingVolume(el.duration);
      const began = performance.now();
      const tick = window.setInterval(() => {
        const t = (performance.now() - began) / 1000;
        if (t >= length) {
          el.pause();
          return window.clearInterval(tick);
        }
        el.volume = Math.min(1, Math.max(0, volumeAt(volume, t)));
      }, 100);
      stoppers.push(() => window.clearInterval(tick));
      musicDone = Promise.race([ended, sleep(length)]);
      await sleep(voiceAt);
      return true;
    } catch {
      return false;
    }
  };

  void (async () => {
    // 1. The opening: the owner's music (first 45 seconds, fading), else the built-in sound.
    const opened = plan.audioUrl ? await playFile(plan.audioUrl, true) : false;
    if (stopped) return;
    if (!opened) {
      const play = SOUNDS[plan.sound];
      if (ctx && play && (await awake(ctx, resumed))) {
        try {
          const wait = play(ctx);
          settle(true);
          await sleep(wait); // the voice starts only once the sound has finished
        } catch {}
      }
    }
    if (stopped) return;
    // 2. The voice (over the fading music, if any): the owner's recording, else the computer voice.
    if (plan.voiceUrl && (await playFile(plan.voiceUrl))) return void musicDone.then(finish);
    if (stopped) return;
    if (!opened) await sleep(0.3);
    speak();
  })();

  return playing;
}

/** Mounted in the staff layout for owners only. */
export function MorningGreeting({ fullName, audioUrl, voiceUrl }: { fullName: string | null; audioUrl: string | null; voiceUrl: string | null }) {
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
    let store: Storage;
    try {
      store = window.localStorage;
    } catch {
      return;
    }
    const off = () => store.getItem(GREET_OFF_KEY) === "1";
    // Rechecked at the moment of playing, so a second tab that already greeted stays quiet.
    const due = () => !off() && store.getItem(GREET_DAY_KEY) !== alaskaDay() && isMorning(alaskaHour());
    if (!due()) return;

    const MAX_TRIES = 3; // per page load; a failed morning is never marked, so a reload can try again
    let tries = 0;
    let attempt: Playing | null = null;
    let gone = false;
    const start = (ctx: Ctx | null) => {
      if (attempt || gone || !due()) {
        if (!attempt && !gone) cleanup(); // greeted in another tab, switched off, or past noon
        return void ctx?.close().catch(() => {});
      }
      tries++;
      const line = greetingLine(fullName, "morning");
      setShown(line);
      const mine = playGreeting({ line, sound: savedSound(), audioUrl, voiceUrl }, { ctx, onEnd: () => setShown(null) });
      attempt = mine;
      void mine.then((ok) => {
        // A greeting that started stays this effect's until it ends, so cleanup can still stop it.
        if (!ok && attempt === mine) attempt = null;
        if (gone) return;
        if (ok) {
          // Only now is this morning used up.
          try {
            store.setItem(GREET_DAY_KEY, alaskaDay());
          } catch {}
          cleanup();
        } else if (tries >= MAX_TRIES) cleanup();
      });
    };
    // A click on the page, but not on a form field or a Jarvis control (so the Off switch can't start it).
    const onClick = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest("input, select, textarea, label, [contenteditable='true'], [data-jarvis-ignore]")) return;
      start(newContext());
    };
    const cleanup = () => window.removeEventListener("click", onClick, true);

    if (audioUrl) void preloadAudio(audioUrl).catch(() => {});
    if (voiceUrl) void preloadAudio(voiceUrl).catch(() => {});
    window.speechSynthesis?.getVoices(); // some browsers fill the voice list late
    window.addEventListener("click", onClick, true); // the first click plays it (and retries if a try fails)
    const probe = newContext();
    const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
    if (probe && probe.state === "running" && active) start(probe); // this browser already allows sound here
    else probe?.close().catch(() => {});
    return () => {
      gone = true;
      cleanup();
      attempt?.stop();
    };
  }, [fullName, audioUrl, voiceUrl]);

  if (!shown) return null;
  return (
    <div className="jarvis-hello" role="status" aria-live="polite" data-jarvis-ignore>
      <span className="jarvis-name">Jarvis</span> {shown}
      <button type="button" className="jarvis-stop" onClick={stopGreeting} aria-label="Stop the greeting">
        Stop
      </button>
    </div>
  );
}

/**
 * Today page, owners only: press it at the evening shutdown and Jarvis says good night,
 * in the owner's recorded good night voice if one was uploaded, else the computer voice.
 */
export function GoodNightButton({ fullName, voiceUrl }: { fullName: string | null; voiceUrl: string | null }) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (voiceUrl) void preloadAudio(voiceUrl).catch(() => {});
  }, [voiceUrl]);
  return (
    <button
      type="button"
      className="btn"
      data-jarvis-ignore
      title="Evening shutdown: Jarvis says good night"
      onClick={() => {
        if (playing) return stopGreeting();
        setPlaying(true);
        void playGreeting({ line: greetingLine(fullName, "night"), sound: "none", voiceUrl }, { onEnd: () => setPlaying(false) });
      }}
    >
      {playing ? "Stop" : "Good night"}
    </button>
  );
}
