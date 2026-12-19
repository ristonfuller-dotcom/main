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
 * Jarvis: on a morning (4 AM to noon, Alaska time), the first time the owner opens Job Manager,
 * play the owner's own uploaded clip (or the built-in sound picked in Settings), and once it has
 * finished, Jarvis says "Good morning, Mr. Fuller." in the best British voice the browser has.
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

export type GreetingPlan = { line: string; sound: GreetSound; audioUrl?: string | null };

/**
 * Plays the owner's clip (if uploaded) or the built-in sound, then Jarvis says the line.
 * Call it from a click, or once the browser already allows sound. Stops anything already playing.
 * Resolves true as soon as something is actually playing, false if nothing could play.
 * onEnd runs once when it has all finished, failed, or been stopped.
 */
export function playGreeting(plan: GreetingPlan, opts: { ctx?: Ctx | null; onEnd?: () => void } = {}): Promise<boolean> {
  stopGreeting();
  const ctx = opts.ctx === undefined ? newContext() : opts.ctx;
  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const timers: number[] = [];
  let source: AudioBufferSourceNode | null = null;
  let el: HTMLAudioElement | null = null;
  let stopped = false;
  let settled = false;
  let resolveStarted: (ok: boolean) => void = () => {};
  const started = new Promise<boolean>((r) => (resolveStarted = r));
  const markStarted = () => {
    if (!settled) {
      settled = true;
      resolveStarted(true);
    }
  };

  const finish = () => {
    if (stopped) return;
    stopped = true;
    timers.forEach((t) => window.clearTimeout(t));
    try {
      source?.stop();
    } catch {}
    el?.pause();
    ctx?.close().catch(() => {});
    if (current === me) current = null;
    if (!settled) {
      settled = true;
      resolveStarted(false);
    }
    opts.onEnd?.();
  };
  const me = {
    stop: () => {
      if (stopped) return;
      synth?.cancel();
      finish();
    },
  };
  current = me;

  // Both of these have to start during the click itself on some phones.
  const resumed = ctx && ctx.state !== "running" ? ctx.resume() : Promise.resolve();
  try {
    if (synth) {
      const warm = new SpeechSynthesisUtterance(" ");
      warm.volume = 0;
      synth.speak(warm);
      synth.getVoices();
    }
  } catch {}

  const speak = () => {
    if (stopped) return;
    if (!synth) return finish();
    synth.cancel();
    const v = pickVoice();
    const natural = !!v && /Natural|Online/i.test(v.name);
    const u = new SpeechSynthesisUtterance(plan.line);
    if (v) u.voice = v;
    u.lang = v?.lang ?? "en-GB";
    u.volume = 1; // loudest the browser voice allows
    // Neural voices already sound right at normal speed; older ones sound better a touch slower and lower.
    u.rate = natural ? 0.98 : 0.9;
    u.pitch = natural ? 1 : 0.92;
    u.onstart = markStarted;
    u.onend = finish;
    u.onerror = finish;
    synth.speak(u);
    timers.push(window.setTimeout(finish, 15000)); // some browsers never report the end of blocked speech
  };
  const speakIn = (seconds: number) => timers.push(window.setTimeout(speak, seconds * 1000));

  void (async () => {
    // 1. The owner's own clip, then the voice once it ends.
    if (plan.audioUrl) {
      try {
        if (ctx) {
          if (!(await awake(ctx, resumed))) throw new Error("blocked");
          const buf = await ctx.decodeAudioData((await preloadAudio(plan.audioUrl)).slice(0));
          if (stopped) return;
          source = ctx.createBufferSource();
          source.buffer = buf;
          source.connect(ctx.destination);
          source.onended = () => speakIn(0.4);
          source.start();
        } else {
          el = new Audio(plan.audioUrl);
          el.volume = 1;
          el.onended = () => speakIn(0.4);
          await el.play();
          if (stopped) return el.pause();
        }
        markStarted();
        return;
      } catch {
        source = null;
        el = null; // fall back to the built-in sound
      }
    }
    if (stopped) return;
    // 2. The built-in sound; the voice starts once it has finished.
    const play = SOUNDS[plan.sound];
    if (ctx && play && (await awake(ctx, resumed))) {
      try {
        const wait = play(ctx);
        markStarted();
        speakIn(wait);
        return;
      } catch {}
    }
    // 3. Voice only.
    speakIn(0.3);
  })();

  return started;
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
    const due = () => !off() && store.getItem(GREET_DAY_KEY) !== alaskaDay() && isMorning(alaskaHour());
    if (!due()) return;

    let tries = 0;
    let busy = false;
    let gone = false;
    const start = (ctx: Ctx | null) => {
      if (busy || gone) return void ctx?.close().catch(() => {});
      if (!due()) {
        cleanup();
        return void ctx?.close().catch(() => {});
      }
      busy = true;
      tries++;
      const line = greetingLine(fullName, "morning");
      setShown(line);
      void playGreeting({ line, sound: savedSound(), audioUrl }, { ctx, onEnd: () => setShown(null) }).then((ok) => {
        busy = false;
        if (ok || tries >= 3) {
          // Only now is today used up. If nothing could play, the next click tries again (up to 3 times).
          try {
            store.setItem(GREET_DAY_KEY, alaskaDay());
          } catch {}
          cleanup();
        }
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
    window.speechSynthesis?.getVoices(); // some browsers fill the voice list late
    const probe = newContext();
    const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
    if (probe && probe.state === "running" && active) {
      start(probe); // this browser already allows sound here
    } else {
      probe?.close().catch(() => {});
      window.addEventListener("click", onClick, true); // wait for the first click
    }
    return () => {
      gone = true;
      cleanup();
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

/** Today page, owners only: press it at the evening shutdown and Jarvis says good night. */
export function GoodNightButton({ fullName }: { fullName: string | null }) {
  const [playing, setPlaying] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      data-jarvis-ignore
      title="Evening shutdown: Jarvis says good night"
      onClick={() => {
        if (playing) return stopGreeting();
        setPlaying(true);
        void playGreeting({ line: greetingLine(fullName, "night"), sound: "none" }, { onEnd: () => setPlaying(false) });
      }}
    >
      {playing ? "Stop" : "Good night"}
    </button>
  );
}
