"use client";

// Jarvis's ring: idle (slow gold breathing), listening (cyan), thinking (fast rings),
// speaking (the bars move with his actual voice when an audio element is given).
// Moves less with the system's Reduce Motion setting.

import { useEffect, useRef } from "react";
import { analyserFor, levelOf } from "./jarvis-sound";

export type OrbState = "idle" | "listening" | "thinking" | "speaking" | "muted";

const BARS = Array.from({ length: 36 }, (_, i) => ({ a: i * 10, w: 0.55 + (((i * 37) % 11) / 10) * 0.9, d: `${((i * 37) % 11) / 20}s` }));

export function JarvisOrb({ state, size = 200, audio = null }: { state: OrbState; size?: number; audio?: HTMLAudioElement | null }) {
  const svg = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    const el = svg.current;
    if (!el || state !== "speaking" || !audio) return;
    const a = analyserFor(audio);
    if (!a) return;
    el.classList.add("is-live");
    const buf = new Uint8Array(new ArrayBuffer(a.fftSize));
    let raf = 0;
    const tick = () => {
      el.style.setProperty("--lvl", levelOf(a, buf).toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      el.classList.remove("is-live");
      el.style.removeProperty("--lvl");
    };
  }, [state, audio]);

  return (
    <svg ref={svg} className={`jv-orb is-${state}`} viewBox="0 0 200 200" width={size} height={size} aria-hidden="true" fill="none">
      <circle className="jv-halo" cx="100" cy="100" r="97" strokeWidth="1.5" />
      <circle className="jv-r1" cx="100" cy="100" r="88" strokeWidth="2" strokeDasharray="1 7" />
      <circle className="jv-r2" cx="100" cy="100" r="78" strokeWidth="3" strokeDasharray="70 18 8 18 30 24" />
      {BARS.map((b) => (
        <g key={b.a} transform={`rotate(${b.a} 100 100)`}>
          <line className="jv-bar" x1="100" y1="44" x2="100" y2="58" strokeWidth="3" style={{ animationDelay: b.d, ["--w" as string]: b.w }} />
        </g>
      ))}
      <circle className="jv-core" cx="100" cy="100" r="34" />
      <circle cx="100" cy="100" r="6" fill="#fff" />
    </svg>
  );
}
