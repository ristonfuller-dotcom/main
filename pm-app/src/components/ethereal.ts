/*
 * Three original "ethereal" greeting sounds (samples Riston heard on 2026-12-19), made live with
 * Web Audio: Angel choir, Crystal shimmer and Deep space arrival. No recordings.
 */
type Ctx = BaseAudioContext;

function env(p: AudioParam, t: number, a: number, peak: number, hold: number, rel: number) {
  p.setValueAtTime(0.0001, t);
  p.exponentialRampToValueAtTime(peak, t + a);
  p.setValueAtTime(peak, t + a + hold);
  p.exponentialRampToValueAtTime(0.0001, t + a + hold + rel);
}

/** Loud, clean output: gentle compressor, make-up gain, soft ceiling. */
function output(ctx: Ctx, makeup: number): AudioNode {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -6;
  comp.knee.value = 4;
  comp.ratio.value = 8;
  comp.attack.value = 0.003;
  comp.release.value = 0.3;
  const mk = ctx.createGain();
  mk.gain.value = makeup;
  const clip = ctx.createWaveShaper();
  const c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) c[i] = (Math.tanh(((i / 1023) * 2 - 1) * 1.2) / Math.tanh(1.2)) * 0.98;
  clip.curve = c;
  comp.connect(mk).connect(clip).connect(ctx.destination);
  return comp;
}

function hallBus(ctx: Ctx, out: AudioNode, sec: number, decay: number, amt: number): AudioNode {
  const len = Math.floor(ctx.sampleRate * sec);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay) * Math.min(1, i / (ctx.sampleRate * 0.04));
  }
  const cv = ctx.createConvolver();
  cv.buffer = b;
  const g = ctx.createGain();
  g.gain.value = amt;
  g.connect(cv).connect(out);
  return g;
}

function noise(ctx: Ctx, sec: number): AudioBufferSourceNode {
  const n = Math.floor(ctx.sampleRate * sec);
  const b = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource();
  s.buffer = b;
  return s;
}

function osc(ctx: Ctx, type: OscillatorType, f: number, detune: number, start: number, stop: number) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = f;
  o.detune.value = detune;
  o.start(start);
  o.stop(stop);
  return o;
}

/** Angel choir: "ahh" voices bloom out of soft air, a high halo, a big hall. */
export function playAngelChoir(ctx: Ctx): number {
  const t0 = ctx.currentTime + 0.05;
  const dry = output(ctx, 1.35);
  const wet = hallBus(ctx, dry, 6, 1.6, 1.1);
  const n = noise(ctx, 5);
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 0.7;
  bp.frequency.setValueAtTime(400, t0);
  bp.frequency.exponentialRampToValueAtTime(6000, t0 + 2.2);
  bp.frequency.exponentialRampToValueAtTime(2500, t0 + 4.5);
  const ng = ctx.createGain();
  env(ng.gain, t0, 2.0, 0.18, 0.3, 2.2);
  n.connect(bp).connect(ng);
  ng.connect(wet);
  ng.connect(dry);
  n.start(t0);
  n.stop(t0 + 5);
  const vsum = ctx.createGain();
  vsum.gain.value = 0.12;
  const form = ctx.createGain();
  env(form.gain, t0 + 0.3, 1.8, 1, 1.6, 2.6);
  for (const [f, q, g] of [[800, 6, 1], [1150, 7, 0.6], [2900, 9, 0.35], [350, 3, 0.5]]) {
    const b = ctx.createBiquadFilter();
    b.type = "bandpass";
    b.frequency.value = f;
    b.Q.value = q;
    const gg = ctx.createGain();
    gg.gain.value = g;
    vsum.connect(b).connect(gg).connect(form);
  }
  form.connect(dry);
  form.connect(wet);
  for (const f of [146.83, 220, 293.66, 369.99, 440, 554.37])
    for (const d of [-12, -4, 5, 13]) {
      const o = osc(ctx, "sawtooth", f, d, t0 + 0.3, t0 + 6.5);
      const vib = osc(ctx, "sine", 4.5 + Math.random(), 0, t0 + 0.3, t0 + 6.5);
      const vg = ctx.createGain();
      vg.gain.value = 6;
      vib.connect(vg).connect(o.detune);
      o.connect(vsum);
    }
  for (const f of [1760, 2217.46]) {
    const g = ctx.createGain();
    env(g.gain, t0 + 1.6, 1.2, 0.05, 1, 2.5);
    osc(ctx, "sine", f, 0, t0 + 1.6, t0 + 6.5).connect(g).connect(wet);
  }
  return 6.0;
}

/** Crystal shimmer: glass bells cascade upward over a soft pad, echoing left to right. */
export function playCrystalShimmer(ctx: Ctx): number {
  const t0 = ctx.currentTime + 0.05;
  const dry = output(ctx, 1.0);
  const wet = hallBus(ctx, dry, 5.5, 1.8, 1.2);
  const dl = ctx.createDelay(1);
  dl.delayTime.value = 0.27;
  const fb = ctx.createGain();
  fb.gain.value = 0.45;
  const pan = ctx.createStereoPanner();
  pan.pan.value = 0.5;
  dl.connect(fb).connect(dl);
  dl.connect(pan).connect(wet);
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(300, t0);
  lp.frequency.exponentialRampToValueAtTime(3000, t0 + 2.5);
  const pg = ctx.createGain();
  env(pg.gain, t0, 1.6, 0.12, 1.8, 2.4);
  lp.connect(pg);
  pg.connect(dry);
  pg.connect(wet);
  for (const f of [146.83, 220, 329.63, 369.99]) for (const d of [-8, 8]) osc(ctx, "triangle", f, d, t0, t0 + 6).connect(lp);
  const notes = [587.33, 659.25, 739.99, 880, 987.77, 1174.66, 1318.51, 1479.98, 1760, 2349.32];
  notes.forEach((f, i) => {
    const at = t0 + 0.4 + i * 0.14;
    for (const [ratio, amp] of [[1, 0.09], [2.76, 0.03], [5.4, 0.012]]) {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(amp, at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 1.8 / ratio + 0.3);
      const p = ctx.createStereoPanner();
      p.pan.value = -0.7 + (1.4 * i) / notes.length;
      osc(ctx, "sine", f * ratio, 0, at, at + 2.2).connect(g).connect(p);
      p.connect(dry);
      p.connect(wet);
      p.connect(dl);
    }
  });
  const n = noise(ctx, 4);
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.setValueAtTime(2000, t0);
  hp.frequency.exponentialRampToValueAtTime(9000, t0 + 2);
  const ng = ctx.createGain();
  env(ng.gain, t0, 1.4, 0.08, 0.2, 1.8);
  n.connect(hp).connect(ng).connect(wet);
  n.start(t0);
  n.stop(t0 + 4);
  return 5.5;
}

/** Deep space arrival: a low rumble rises with a wide whoosh, then a soaring glassy chord shimmers in. */
export function playDeepSpace(ctx: Ctx): number {
  const t0 = ctx.currentTime + 0.05;
  const dry = output(ctx, 0.85);
  const wet = hallBus(ctx, dry, 7, 1.4, 1.0);
  const sub = osc(ctx, "sine", 36.7, 0, t0, t0 + 6);
  sub.frequency.setValueAtTime(36.7, t0);
  sub.frequency.exponentialRampToValueAtTime(73.4, t0 + 2.4);
  const sg = ctx.createGain();
  env(sg.gain, t0, 2.2, 0.5, 0.6, 2.8);
  sub.connect(sg).connect(dry);
  const n = noise(ctx, 5);
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 2.5;
  bp.frequency.setValueAtTime(150, t0);
  bp.frequency.exponentialRampToValueAtTime(3500, t0 + 2.3);
  bp.frequency.exponentialRampToValueAtTime(400, t0 + 4.8);
  const ng = ctx.createGain();
  env(ng.gain, t0, 2.1, 0.35, 0.1, 2.5);
  const p = ctx.createStereoPanner();
  p.pan.setValueAtTime(-0.9, t0);
  p.pan.linearRampToValueAtTime(0.9, t0 + 4.5);
  n.connect(bp).connect(ng).connect(p);
  p.connect(dry);
  p.connect(wet);
  n.start(t0);
  n.stop(t0 + 5);
  const trem = ctx.createGain();
  trem.gain.value = 0.6;
  const lfo = osc(ctx, "sine", 6, 0, t0, t0 + 7);
  const lg = ctx.createGain();
  lg.gain.value = 0.4;
  lfo.connect(lg).connect(trem.gain);
  const cg = ctx.createGain();
  env(cg.gain, t0 + 1.9, 1.0, 0.22, 1.4, 2.8);
  trem.connect(cg);
  cg.connect(dry);
  cg.connect(wet);
  for (const f of [293.66, 440, 554.37, 659.25, 880, 1108.73, 1318.51]) for (const d of [-6, 6]) osc(ctx, "sine", f, d, t0 + 1.9, t0 + 7.2).connect(trem);
  return 6.5;
}
