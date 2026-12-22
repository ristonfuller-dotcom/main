"use client";

// Jarvis full screen: the morning briefing and long answers like "Status report".
// The ring talks with his voice, the caption follows the sentence he's on, and each
// panel lights up when he gets to it. Escape or Close leaves; nothing is lost.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Mood } from "@/lib/jarvis/report";
import { JarvisOrb, type OrbState } from "./JarvisOrb";
import { startWind } from "./jarvis-sound";

export type StagePanel = { key: string; label: string; value: string; sub?: string; tone?: "cold" | "warn" | "gold" | "plain"; match?: RegExp };

/** Split spoken text into sentences for captions. */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .filter(Boolean);
}

/** The sentence playing at `t` seconds of `dur`, by share of characters. */
export function sentenceAt(sentences: string[], t: number, dur: number): number {
  if (!sentences.length || !(dur > 0)) return 0;
  const total = sentences.reduce((n, s) => n + s.length, 0);
  const target = (Math.min(t, dur) / dur) * total;
  let run = 0;
  for (let i = 0; i < sentences.length; i++) {
    run += sentences[i].length;
    if (target < run) return i;
  }
  return sentences.length - 1;
}

/** Which panel each sentence belongs to: the first panel it matches, else the one before. */
export function panelsBySentence(sentences: string[], panels: StagePanel[]): number[] {
  // Nothing to match on: spread the panels evenly over what he says.
  if (!panels.some((p) => p.match)) return sentences.map((_, i) => Math.min(panels.length - 1, Math.floor((i * panels.length) / Math.max(1, sentences.length))));
  let cur = -1;
  return sentences.map((s) => {
    const hit = panels.findIndex((p, i) => i > cur && p.match?.test(s));
    if (hit >= 0) cur = hit;
    return cur;
  });
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function JarvisStage({
  title,
  script,
  panels,
  audio,
  orb,
  onClose,
  controls,
  note,
  mood = null,
}: {
  title: string;
  script: string;
  panels: StagePanel[];
  audio: HTMLAudioElement | null;
  orb: OrbState;
  onClose: () => void;
  controls?: ReactNode;
  note?: string | null;
  /** Status report: the threat level colors the ring, and a storm darkens the screen. */
  mood?: Mood | null;
}) {
  const sentences = useMemo(() => sentencesOf(script), [script]);
  const owner = useMemo(() => panelsBySentence(sentences, panels), [sentences, panels]);
  const [idx, setIdx] = useState(0);
  const [clock, setClock] = useState({ t: 0, d: 0 });
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // Follow the voice: which sentence, how far in.
  useEffect(() => {
    if (!audio) return;
    let raf = 0;
    let last = -1;
    const tick = () => {
      const d = Number.isFinite(audio.duration) ? audio.duration : 0;
      const i = sentenceAt(sentences, audio.currentTime, d);
      if (i !== last) {
        last = i;
        setIdx(i);
      }
      setClock((c) => (Math.floor(c.t) === Math.floor(audio.currentTime) && c.d === Math.floor(d) ? c : { t: audio.currentTime, d: Math.floor(d) }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [audio, sentences]);

  // No voice playing: show it all.
  const live = !!audio && orb === "speaking";
  // Storm mode: wind under his voice, only while he talks.
  const windy = live && !!mood?.storm;
  useEffect(() => (windy ? startWind() : undefined), [windy]);
  const at = live ? idx : sentences.length - 1;
  const reached = Math.max(-1, ...owner.slice(0, at + 1));
  const active = live ? owner[at] : -1;

  useEffect(() => {
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      html.style.overflow = before;
    };
  }, [onClose]);

  return (
    <div className={`jv-stage${mood ? ` lv-${mood.level}` : ""}${mood?.storm ? " is-storm" : ""}`} role="dialog" aria-modal="true" aria-label={title} data-jarvis-ignore>
      {mood?.storm ? <div className="jv-snow" aria-hidden="true" /> : null}
      <header className="jv-stage-top">
        <span className="jv-mono jv-gold">JARVIS · {title.toUpperCase()}</span>
        <span className="jv-mono jv-dim">{clock.d ? `${fmt(clock.t)} / ${fmt(clock.d)}` : ""}</span>
        <span className="jv-stage-ctrl">
          {controls}
          <button type="button" ref={closeRef} className="jv-sq" onClick={onClose}>
            Close
          </button>
        </span>
      </header>
      <div className="jv-stage-body">
        <div className="jv-stage-voice">
          <JarvisOrb state={orb} size={240} audio={audio} />
          <p className="jv-stage-caption" aria-live="polite">
            {sentences[at] ?? ""}
          </p>
          {live && sentences[at + 1] ? <p className="jv-stage-next">{sentences[at + 1]}</p> : null}
          {note ? <p className="jv-stage-next">{note}</p> : null}
        </div>
        <div className="jv-stage-panels">
          {panels.map((p, i) => (
            <div key={p.key} className={`jv-panel${i === active ? " is-on" : ""}${i <= reached || !live ? " is-seen" : ""}`}>
              <span className="jv-mono">{p.label}</span>
              <div>
                <strong className={`tone-${p.tone ?? "plain"}`}>{p.value}</strong>
                {p.sub ? <span>{p.sub}</span> : null}
              </div>
            </div>
          ))}
        </div>
      </div>
      {panels.length ? (
        <div className="jv-chapters" style={{ gridTemplateColumns: `repeat(${panels.length}, minmax(0, 1fr))` }}>
          {panels.map((p, i) => (
            <div key={p.key} className={i < reached || (!live && i <= reached) ? "is-done" : i === active ? "is-on" : ""}>
              <i />
              <span className="jv-mono">{p.label}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
