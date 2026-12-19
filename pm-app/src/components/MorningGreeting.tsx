"use client";

import { useEffect, useState } from "react";
import { GREET_DAY_KEY, GREET_OFF_KEY, alaskaDay, alaskaHour, greetingLine } from "@/lib/greeting";

/*
 * Jarvis: the first time the owner opens Job Manager each day (Alaska time), play a short
 * original "arrival" sound made right here in the browser (no recording, no movie clip),
 * then say "Good morning, Mr. Fuller" in the browser's own voice.
 * Browsers don't let a page make sound until you tap or click it once, so if sound is still
 * blocked the greeting waits for the first tap or key press, then plays.
 */

type Ctx = AudioContext;

function newContext(): Ctx | null {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return AC ? new AC() : null;
}

/** A soft room echo, made from decaying noise. */
function reverb(ctx: Ctx, seconds = 3.2): ConvolverNode {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
  }
  const c = ctx.createConvolver();
  c.buffer = buf;
  return c;
}

/** The original whoosh: rising air sweep, a low swell, a shimmering chord and high sparkles (about 4 seconds). */
export function playWhoosh(ctx: Ctx): number {
  const t0 = ctx.currentTime + 0.05;
  // Max volume: push the mix hard into a limiter, then bring it right up to full scale.
  const out = ctx.createDynamicsCompressor();
  out.threshold.value = -18;
  out.knee.value = 6;
  out.ratio.value = 20;
  out.attack.value = 0.002;
  out.release.value = 0.15;
  const makeup = ctx.createGain();
  makeup.gain.value = 2.6;
  const clip = ctx.createWaveShaper(); // soft safety ceiling so it never crackles
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * 1.2) / Math.tanh(1.2) * 0.98;
  clip.curve = curve;
  out.connect(makeup).connect(clip).connect(ctx.destination);
  const master = ctx.createGain();
  master.gain.value = 1.6;
  master.connect(out);
  const wet = ctx.createGain();
  wet.gain.value = 0.55;
  const rv = reverb(ctx);
  wet.connect(rv).connect(master);
  // Echo for the sparkles.
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.32;
  const fb = ctx.createGain();
  fb.gain.value = 0.38;
  delay.connect(fb).connect(delay);
  delay.connect(wet);

  // 1. Air sweep: filtered noise that rises and passes left to right.
  const nLen = Math.floor(ctx.sampleRate * 3);
  const nBuf = ctx.createBuffer(1, nLen, ctx.sampleRate);
  const nd = nBuf.getChannelData(0);
  for (let i = 0; i < nLen; i++) nd[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource();
  noise.buffer = nBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(180, t0);
  bp.frequency.exponentialRampToValueAtTime(4200, t0 + 1.3);
  bp.frequency.exponentialRampToValueAtTime(700, t0 + 2.9);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.0001, t0);
  ng.gain.exponentialRampToValueAtTime(0.5, t0 + 1.2);
  ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.9);
  const pan = ctx.createStereoPanner();
  pan.pan.setValueAtTime(-0.8, t0);
  pan.pan.linearRampToValueAtTime(0.8, t0 + 2.6);
  noise.connect(bp).connect(ng).connect(pan);
  pan.connect(master);
  pan.connect(wet);
  noise.start(t0);
  noise.stop(t0 + 3);

  // 2. Low swell that lands as the sweep peaks.
  const sub = ctx.createOscillator();
  sub.type = "sine";
  sub.frequency.setValueAtTime(41, t0);
  sub.frequency.exponentialRampToValueAtTime(73.4, t0 + 1.3);
  const sg = ctx.createGain();
  sg.gain.setValueAtTime(0.0001, t0);
  sg.gain.exponentialRampToValueAtTime(0.55, t0 + 1.3);
  sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 4);
  sub.connect(sg).connect(master);
  sub.start(t0);
  sub.stop(t0 + 4.1);

  // 3. Shimmering chord (D, A, D, F sharp, E), each note two slightly detuned voices.
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(500, t0 + 0.8);
  lp.frequency.exponentialRampToValueAtTime(5000, t0 + 2.2);
  const pg = ctx.createGain();
  pg.gain.setValueAtTime(0.0001, t0 + 0.8);
  pg.gain.exponentialRampToValueAtTime(0.16, t0 + 1.8);
  pg.gain.setValueAtTime(0.16, t0 + 2.6);
  pg.gain.exponentialRampToValueAtTime(0.0001, t0 + 4.6);
  lp.connect(pg);
  pg.connect(master);
  pg.connect(wet);
  for (const f of [146.83, 220, 293.66, 369.99, 659.25]) {
    for (const cents of [-7, 7]) {
      const o = ctx.createOscillator();
      o.type = f < 200 ? "sawtooth" : "triangle";
      o.frequency.value = f;
      o.detune.value = cents;
      const g = ctx.createGain();
      g.gain.value = f < 200 ? 0.25 : 0.5;
      o.connect(g).connect(lp);
      o.start(t0 + 0.8);
      o.stop(t0 + 4.7);
    }
  }

  // 4. High sparkles drifting in through the echo.
  [1174.66, 1479.98, 1760, 2349.32].forEach((f, i) => {
    const at = t0 + 1.25 + i * 0.16;
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.07, at + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
    o.connect(g);
    g.connect(delay);
    g.connect(wet);
    o.start(at);
    o.stop(at + 1);
  });

  return 1.9; // seconds until the voice should start (as the chord blooms)
}

/** A calm English voice if the computer has one; otherwise the browser's default. */
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const en = voices.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  const want = [/UK English Male/i, /Daniel/i, /Ryan/i, /George/i, /Arthur/i, /Thomas/i, /Oliver/i, /Brian/i, /Guy/i, /David/i, /Mark/i];
  for (const re of want) {
    const v = en.find((x) => re.test(x.name));
    if (v) return v;
  }
  return en.find((v) => v.lang.toLowerCase() === "en-gb") ?? en[0] ?? null;
}

export function say(text: string) {
  const s = window.speechSynthesis;
  if (!s) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) u.voice = v;
  u.lang = v?.lang ?? "en-GB";
  u.volume = 1; // loudest the browser voice allows
  u.rate = 0.92;
  u.pitch = 0.9;
  s.cancel();
  s.speak(u);
}

/** Play the whole greeting. Call it from a tap, or once the browser already allows sound. */
export async function playGreeting(line: string, ctx: Ctx | null = newContext()) {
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
  if (ctx) {
    try {
      if (ctx.state !== "running") await ctx.resume();
      wait = playWhoosh(ctx);
      window.setTimeout(() => ctx.close().catch(() => {}), 6000);
    } catch {}
  }
  window.setTimeout(() => say(line), wait * 1000);
}

/** Mounted in the staff layout for owners only. */
export function MorningGreeting({ fullName }: { fullName: string | null }) {
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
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
      const line = greetingLine(fullName, alaskaHour());
      try {
        store.setItem(GREET_DAY_KEY, alaskaDay());
      } catch {}
      setShown(line);
      window.setTimeout(() => setShown(null), 7000);
      void playGreeting(line, ctx);
    };
    const events = ["pointerdown", "keydown", "touchend"] as const;
    const cleanup = () => events.forEach((e) => window.removeEventListener(e, go, true));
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
  }, [fullName]);

  if (!shown) return null;
  return (
    <div className="jarvis-hello" role="status" aria-live="polite">
      <span className="jarvis-name">Jarvis</span> {shown}
    </div>
  );
}
