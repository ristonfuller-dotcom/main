"use client";

// Jarvis's interface sounds (original, made in the browser, no files) and the live
// level of his voice for the ring. Everything respects the Ask Jarvis mute.

const MUTE_KEY = "jm_jarvis_mute";
type Ctx = AudioContext;
let ctx: Ctx | null = null;

function audio(): Ctx | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!C) return null;
      ctx = new C();
    }
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

export function jarvisMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

/** One soft tone: frequency in Hz, start offset and length in seconds. */
function tone(c: Ctx, freq: number, at: number, len: number, gain: number, type: OscillatorType = "sine") {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  const t = c.currentTime + at;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + len + 0.05);
}

export type Cue = "listen" | "sent" | "answer" | "error" | "open";

/** Short interface sounds: listening starts, question sent, answer ready, something failed, a briefing opens. */
export function cue(kind: Cue): void {
  if (jarvisMuted()) return;
  const c = audio();
  if (!c) return;
  switch (kind) {
    case "listen":
      tone(c, 880, 0, 0.09, 0.05);
      tone(c, 1320, 0.07, 0.14, 0.05);
      break;
    case "sent":
      tone(c, 1320, 0, 0.08, 0.04);
      tone(c, 990, 0.06, 0.12, 0.04);
      break;
    case "answer":
      tone(c, 523.25, 0, 0.5, 0.035, "triangle");
      tone(c, 783.99, 0.06, 0.55, 0.03, "triangle");
      tone(c, 1046.5, 0.12, 0.7, 0.025, "sine");
      break;
    case "open":
      tone(c, 392, 0, 0.9, 0.03, "triangle");
      tone(c, 587.33, 0.1, 0.9, 0.025, "sine");
      tone(c, 783.99, 0.2, 1.1, 0.02, "sine");
      break;
    case "error":
      tone(c, 220, 0, 0.18, 0.05, "triangle");
      tone(c, 196, 0.12, 0.22, 0.04, "triangle");
      break;
  }
}

/** Storm mode's wind: soft filtered noise that rises and falls. Returns a function that fades it out. */
export function startWind(): (() => void) | undefined {
  if (jarvisMuted()) return undefined;
  const c = audio();
  if (!c) return undefined;
  const noise = c.createBuffer(1, c.sampleRate * 4, c.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const band = c.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 420;
  band.Q.value = 1.4;
  // Gusts: the pitch of the wind wanders slowly.
  const gust = c.createOscillator();
  gust.frequency.value = 0.13;
  const depth = c.createGain();
  depth.gain.value = 220;
  gust.connect(depth).connect(band.frequency);
  const vol = c.createGain();
  vol.gain.setValueAtTime(0.0001, c.currentTime);
  // Well under his voice.
  vol.gain.exponentialRampToValueAtTime(0.05, c.currentTime + 2.5);
  src.connect(band).connect(vol).connect(c.destination);
  src.start();
  gust.start();
  return () => {
    const t = c.currentTime;
    vol.gain.cancelScheduledValues(t);
    vol.gain.setTargetAtTime(0.0001, t, 0.4);
    src.stop(t + 2);
    gust.stop(t + 2);
  };
}

// Each audio element can only be routed through the browser's sound graph once.
const taps = new WeakMap<HTMLMediaElement, AnalyserNode>();

/** An analyser on an audio element (it keeps playing to the speakers), or null if the browser can't. */
export function analyserFor(el: HTMLMediaElement): AnalyserNode | null {
  const have = taps.get(el);
  if (have) return have;
  const c = audio();
  // Routing a voice through a sound graph that's still asleep would silence it: only when running.
  if (!c || c.state !== "running") return null;
  try {
    const src = c.createMediaElementSource(el);
    const a = c.createAnalyser();
    a.fftSize = 256;
    a.smoothingTimeConstant = 0.6;
    src.connect(a);
    a.connect(c.destination);
    taps.set(el, a);
    return a;
  } catch {
    return null;
  }
}

/** How loud the voice is right now, 0 to 1. */
export function levelOf(a: AnalyserNode, buf: Uint8Array<ArrayBuffer>): number {
  a.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / buf.length) * 5);
}
