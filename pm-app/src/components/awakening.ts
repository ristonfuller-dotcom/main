/*
 * "Awakening": the Jarvis greeting sound (Riston's pick, 2026-12-19). Original, made live
 * with Web Audio: wind, a quiet minor choir and trembling strings build, a distant horn swells,
 * then one huge D minor chord lands with a deep boom and a long echo (about 9 seconds).
 */
type Ctx = BaseAudioContext;
type Param = AudioParam;

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

function env(p: Param, t: number, a: number, peak: number, hold: number, rel: number) {
  p.setValueAtTime(0.0001, t);
  p.exponentialRampToValueAtTime(peak, t + a);
  p.setValueAtTime(peak, t + a + hold);
  p.exponentialRampToValueAtTime(0.0001, t + a + hold + rel);
}

/** Loud but clean output: gentle compressor and a soft ceiling so it never crackles. */
function output(ctx: Ctx): AudioNode {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -8;
  comp.knee.value = 6;
  comp.ratio.value = 6;
  comp.attack.value = 0.005;
  comp.release.value = 0.3;
  const clip = ctx.createWaveShaper();
  const c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) c[i] = (Math.tanh(((i / 1023) * 2 - 1) * 1.2) / Math.tanh(1.2)) * 0.98;
  clip.curve = c;
  comp.connect(clip).connect(ctx.destination);
  return comp;
}

/** A huge hall (9 second echo) with a short pre-delay. */
function bus(ctx: Ctx, wetAmt: number): AudioNode {
  const out = output(ctx);
  const len = Math.floor(ctx.sampleRate * 9);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.2) * Math.min(1, i / (ctx.sampleRate * 0.05));
  }
  const conv = ctx.createConvolver();
  conv.buffer = buf;
  const wet = ctx.createGain();
  wet.gain.value = wetAmt;
  const pd = ctx.createDelay(1);
  pd.delayTime.value = 0.06;
  wet.connect(pd).connect(conv).connect(out);
  const b = ctx.createGain();
  b.connect(out);
  b.connect(wet);
  return b;
}

function osc(ctx: Ctx, type: OscillatorType, freq: number, detune: number, start: number, stop: number): OscillatorNode {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  o.detune.value = detune;
  o.start(start);
  o.stop(stop);
  return o;
}

function vibrato(ctx: Ctx, target: Param, rate: number, depth: number, start: number, stop: number) {
  const v = osc(ctx, "sine", rate, 0, start, stop);
  const g = ctx.createGain();
  g.gain.value = depth;
  v.connect(g).connect(target);
}

function strings(ctx: Ctx, out: AudioNode, notes: number[], t: number, a: number, peak: number, hold: number, rel: number, bright: number) {
  const end = t + a + hold + rel + 0.1;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.Q.value = 0.5;
  lp.frequency.setValueAtTime(bright * 0.4, t);
  lp.frequency.linearRampToValueAtTime(bright, t + a);
  const g = ctx.createGain();
  env(g.gain, t, a, peak, hold, rel);
  lp.connect(g).connect(out);
  for (const m of notes)
    for (const d of [-9, -3, 4, 10]) {
      const o = osc(ctx, "sawtooth", mtof(m), d, t, end);
      vibrato(ctx, o.detune, 5 + Math.random() * 0.8, 7, t, end);
      const og = ctx.createGain();
      og.gain.value = 0.05;
      o.connect(og).connect(lp);
    }
}

function choir(ctx: Ctx, out: AudioNode, notes: number[], t: number, a: number, peak: number, hold: number, rel: number, vowel: "ah" | "oh") {
  const end = t + a + hold + rel + 0.1;
  const formants = vowel === "ah" ? [[750, 6, 1], [1150, 7, 0.55], [2800, 9, 0.3]] : [[450, 6, 1], [800, 7, 0.5], [2600, 9, 0.2]];
  const sum = ctx.createGain();
  sum.gain.value = 0.06;
  const g = ctx.createGain();
  env(g.gain, t, a, peak, hold, rel);
  g.connect(out);
  for (const [f, q, gv] of formants) {
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = f;
    bp.Q.value = q;
    const gg = ctx.createGain();
    gg.gain.value = gv * 3;
    sum.connect(bp).connect(gg).connect(g);
  }
  for (const m of notes)
    for (const d of [-14, -5, 6, 15]) {
      const o = osc(ctx, "sawtooth", mtof(m), d, t, end);
      vibrato(ctx, o.detune, 4.2 + Math.random(), 9, t, end);
      o.connect(sum);
    }
}

function brass(ctx: Ctx, out: AudioNode, notes: number[], t: number, a: number, peak: number, hold: number, rel: number) {
  const end = t + a + hold + rel + 0.1;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.Q.value = 1.5;
  lp.frequency.setValueAtTime(150, t);
  lp.frequency.exponentialRampToValueAtTime(1400, t + a);
  lp.frequency.exponentialRampToValueAtTime(600, t + a + hold + rel);
  const g = ctx.createGain();
  env(g.gain, t, a, peak, hold, rel);
  lp.connect(g).connect(out);
  for (const m of notes)
    for (const d of [-6, 0, 7]) {
      const og = ctx.createGain();
      og.gain.value = 0.12;
      osc(ctx, "sawtooth", mtof(m), d, t, end).connect(og).connect(lp);
    }
}

function horn(ctx: Ctx, out: AudioNode, m: number, at: number, len: number, amp: number) {
  const end = at + len + 0.5;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.Q.value = 0.7;
  lp.frequency.setValueAtTime(300, at);
  lp.frequency.linearRampToValueAtTime(1100, at + len * 0.5);
  lp.frequency.linearRampToValueAtTime(500, at + len);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(amp, at + 0.5);
  g.gain.setValueAtTime(amp, at + len - 0.6);
  g.gain.exponentialRampToValueAtTime(0.0001, at + len + 0.4);
  lp.connect(g).connect(out);
  for (const [type, d, v] of [["sawtooth", -4, 0.12], ["sawtooth", 5, 0.12], ["square", 0, 0.05], ["sine", -1200, 0.15]] as const) {
    const o = osc(ctx, type, mtof(m), d, at, end);
    const vb = osc(ctx, "sine", 4.8, 0, at, end);
    const vg = ctx.createGain();
    vg.gain.setValueAtTime(0, at);
    vg.gain.linearRampToValueAtTime(8, at + len);
    vb.connect(vg).connect(o.detune);
    const og = ctx.createGain();
    og.gain.value = v;
    o.connect(og).connect(lp);
  }
}

function boom(ctx: Ctx, out: AudioNode, t: number, amp: number, f0: number) {
  const o = osc(ctx, "sine", f0 * 1.5, 0, t, t + 2.3);
  o.frequency.setValueAtTime(f0 * 1.5, t);
  o.frequency.exponentialRampToValueAtTime(f0, t + 0.15);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(amp, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
  o.connect(g).connect(out);
  const len = Math.floor(ctx.sampleRate * 0.3);
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
  const n = ctx.createBufferSource();
  n.buffer = b;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 900;
  const ng = ctx.createGain();
  ng.gain.value = amp * 0.6;
  n.connect(lp).connect(ng).connect(out);
  n.start(t);
}

function wind(ctx: Ctx, out: AudioNode, t: number, dur: number, amp: number) {
  const len = Math.floor(ctx.sampleRate * dur);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  const n = ctx.createBufferSource();
  n.buffer = b;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 0.8;
  bp.frequency.value = 500;
  vibrato(ctx, bp.frequency, 0.15, 350, t, t + dur);
  const g = ctx.createGain();
  env(g.gain, t, 1.5, amp, dur - 4, 2.4);
  n.connect(bp).connect(g).connect(out);
  n.start(t);
  n.stop(t + dur);
}

/** Plays "Awakening". Returns seconds until the voice should start (after the big chord has rung out). */
export function playAwakening(ctx: Ctx): number {
  const t = ctx.currentTime + 0.05;
  const out = bus(ctx, 1.3);
  wind(ctx, out, t, 9, 0.05);
  choir(ctx, out, [50, 53, 57], t, 2.6, 0.6, 0.3, 0.6, "oh");
  // trembling strings
  const trem = ctx.createGain();
  trem.gain.value = 0.5;
  vibrato(ctx, trem.gain, 9, 0.5, t, t + 4);
  trem.connect(out);
  strings(ctx, trem, [62, 65, 69], t + 0.4, 2.4, 0.5, 0.2, 0.5, 2000);
  horn(ctx, out, 57, t + 1.0, 2.2, 0.45);
  // the big chord
  const h = t + 3.0;
  boom(ctx, out, h, 1.0, 46);
  choir(ctx, out, [50, 57, 62, 65, 69], h, 0.5, 0.9, 1.4, 3.2, "ah");
  strings(ctx, out, [38, 50, 57, 62, 65, 69], h, 0.4, 0.8, 1.4, 3.2, 2600);
  brass(ctx, out, [26, 38, 45], h, 0.3, 0.8, 1.2, 3.0);
  return 7.0;
}
