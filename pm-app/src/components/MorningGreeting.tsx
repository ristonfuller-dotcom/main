"use client";

import { useEffect, useState } from "react";
import { floorTaken, takeFloor } from "./jarvis-floor";
import { playAwakening } from "./awakening";
import { playAngelChoir, playCrystalShimmer, playDeepSpace } from "./ethereal";
import {
  GREET_DAY_KEY,
  GREET_NEXT_KEY,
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
 * finished, Jarvis's morning voice: today's new line from /jarvis/greeting, never
 * a recording. When the live voice isn't available, the line is shown on screen instead.
 * At the evening shutdown the owner presses Good night and the good night recording plays.
 * Good night is only ever the owner's own recording.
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

/** What the live greeting says, once it has arrived (the caption), and whether it came without a voice. */
let liveLine: string | null = null;
let voiceless = false;
/** Why there was no voice, in words for the owner. */
let voiceProblem: string | null = null;

/** The live greeting as text, with the reason when it has no voice. Null until it has arrived. */
export function liveCaption(): string | null {
  return liveLine && voiceless && voiceProblem ? `${liveLine} (No voice: ${voiceProblem})` : liveLine;
}

/** Greeting audio, fetched ahead of time so it starts instantly. A failed fetch is forgotten so the next try fetches again. */
const audioCache = new Map<string, Promise<ArrayBuffer>>();
export function preloadAudio(url: string) {
  let p = audioCache.get(url);
  if (!p) {
    p = fetch(url, { credentials: "same-origin", signal: url.startsWith(LIVE_GREETING) ? AbortSignal.timeout(LIVE_WAIT_MS) : undefined }).then(async (r) => {
      // The words come even when the voice doesn't.
      const line = r.headers.get("x-jarvis-line");
      if (line) {
        liveLine = decodeURIComponent(line);
        voiceless = !r.ok;
        voiceProblem = r.ok ? null : (((await r.clone().json().catch(() => null)) as { error?: string } | null)?.error ?? null);
      }
      if (!r.ok) throw new Error("missing");
      return r.arrayBuffer();
    });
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
 * sound: the built-in sound.
 * audioUrl: the owner's opening music (plays first, in place of the built-in sound).
 * live: say today's morning line in Jarvis's live voice.
 * voiceUrl: the owner's good night recording.
 */
export type GreetingPlan = { sound: GreetSound; audioUrl?: string | null; voiceUrl?: string | null; live?: boolean };

/** Today's spoken greeting, made by the server; a new line each day. */
const LIVE_GREETING = "/jarvis/greeting";
/** By day, so a page left open overnight never plays yesterday's line. */
const liveUrl = () => `${LIVE_GREETING}?day=${alaskaDay()}`;
/** The live line has this long to arrive. */
const LIVE_WAIT_MS = 25_000;
/** Without a voice, how long the line stays on screen. */
const READ_SECONDS = 8;

/** A play in progress: resolves true as soon as something is actually playing, false if nothing could. */
export type Playing = Promise<boolean> & { stop: () => void };

/**
 * Plays the opening (the owner's music, else the built-in sound), then the voice (the owner's
 * Jarvis recording, if there is one). Call it from a click, or once the browser
 * already allows sound. Stops anything already playing. onEnd runs once when it has all
 * finished, failed, or been stopped.
 */
export function playGreeting(plan: GreetingPlan, opts: { ctx?: Ctx | null; onEnd?: () => void } = {}): Playing {
  const timers: number[] = [];
  const stoppers: (() => void)[] = [];
  // Resolves once the opening music has fully faded out, so the end of the voice doesn't cut it off.
  let musicDone: Promise<void> = Promise.resolve();
  let stopped = false;
  let settled = false;
  let resolveStarted: (ok: boolean) => void = () => {};
  const started = new Promise<boolean>((r) => (resolveStarted = r));
  const settle = (ok: boolean) => {
    if (!settled) {
      settled = true;
      resolveStarted(ok);
    }
  };
  const ctx = opts.ctx === undefined ? newContext() : opts.ctx;

  const finish = () => {
    if (stopped) return;
    stopped = true;
    timers.forEach((t) => window.clearTimeout(t));
    for (const s of stoppers) {
      try {
        s();
      } catch {}
    }
    ctx?.close().catch(() => {});
    if (current === me) current = null;
    release();
    settle(false);
    opts.onEnd?.();
  };
  const me = { stop: finish };
  current = me;
  // Stops any greeting, briefing or answer already playing.
  const release = takeFloor(finish);
  const playing = Object.assign(started, { stop: finish });

  // These have to start during the click itself on some phones.
  const resumed = ctx && ctx.state !== "running" ? ctx.resume() : Promise.resolve();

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
    // 2. The voice (over the fading music, if any): today's live line, or the good night recording.
    if (plan.live) {
      const spoke = await playFile(liveUrl());
      if (!spoke && !stopped && liveLine && voiceless) {
        settle(true); // no voice today: the line on screen is the greeting
        await sleep(READ_SECONDS);
      }
    } else if (plan.voiceUrl) await playFile(plan.voiceUrl);
    void musicDone.then(finish);
  })();

  return playing;
}

/** Fired on window when the morning greeting has finished (or failed), so the briefing can follow. */
export const GREETING_ENDED = "jm:greeting-ended";

/** Fire this from a click to start the morning greeting if it's due. */
export const START_GREETING = "jm:start-greeting";

/** True when this device would play the morning greeting on the next click. */
export function greetingPending(): boolean {
  try {
    const store = window.localStorage;
    if (store.getItem(GREET_OFF_KEY) === "1") return false;
    return store.getItem(GREET_NEXT_KEY) === "1" || (store.getItem(GREET_DAY_KEY) !== alaskaDay() && isMorning(alaskaHour()));
  } catch {
    return false;
  }
}

/** Mounted in the staff layout for owners only. */
export function MorningGreeting({ fullName, audioUrl }: { fullName: string | null; audioUrl: string | null }) {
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
    // "Play on next open" plays at any hour; otherwise once a morning.
    const asked = () => store.getItem(GREET_NEXT_KEY) === "1";
    const due = () => !off() && (asked() || (store.getItem(GREET_DAY_KEY) !== alaskaDay() && isMorning(alaskaHour())));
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
      // Jarvis is already talking (here or in another tab): never over him. A later click can start it.
      if (floorTaken()) return void ctx?.close().catch(() => {});
      tries++;
      const line = greetingLine(fullName, "morning");
      setShown(line);
      // The caption becomes today's line as soon as it's here (usually before the first click).
      const caption = () => {
        if (attempt === mine && !ended && liveLine) setShown(liveCaption());
      };
      void preloadAudio(liveUrl()).then(caption, caption);
      let ended = false;
      const mine = playGreeting(
        { sound: savedSound(), audioUrl, live: true },
        {
          ctx,
          onEnd: () => {
            ended = true;
            setShown(null);
            // Jarvis's morning briefing (when it's due) follows the greeting.
            window.dispatchEvent(new Event(GREETING_ENDED));
          },
        },
      );
      attempt = mine;
      void mine.then((ok) => {
        // A greeting that started stays this effect's until it ends, so cleanup can still stop it.
        if (!ok && attempt === mine) attempt = null;
        if (gone) return;
        if (ok) {
          // Only now is this morning used up.
          try {
            store.setItem(GREET_DAY_KEY, alaskaDay());
            store.removeItem(GREET_NEXT_KEY);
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
    const onAsked = () => start(newContext());
    const cleanup = () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener(START_GREETING, onAsked);
    };

    if (audioUrl) void preloadAudio(audioUrl).catch(() => {});
    void preloadAudio(liveUrl()).catch(() => {});
    window.addEventListener(START_GREETING, onAsked);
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
  }, [fullName, audioUrl]);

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
 * in the owner's recorded good night voice. Shown only once that recording is uploaded.
 */
export function GoodNightButton({ voiceUrl }: { voiceUrl: string | null }) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (voiceUrl) void preloadAudio(voiceUrl).catch(() => {});
  }, [voiceUrl]);
  if (!voiceUrl) return null;
  return (
    <button
      type="button"
      className="btn"
      data-jarvis-ignore
      title="Evening shutdown: Jarvis says good night"
      onClick={() => {
        if (playing) return stopGreeting();
        setPlaying(true);
        void playGreeting({ sound: "none", voiceUrl }, { onEnd: () => setPlaying(false) });
      }}
    >
      {playing ? "Stop" : "Good night"}
    </button>
  );
}
