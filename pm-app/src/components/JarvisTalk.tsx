"use client";

import { useEffect, useRef, useState } from "react";

/*
 * Talk to Jarvis (owner only, on Today). Tap the mic, ask, tap again (or it stops
 * itself after 30 seconds). Or type the question. Jarvis answers on screen and
 * says a short version in the Jarvis voice. Only one answer plays at a time;
 * Mute stops it speaking on this device; Replay plays the last answer again.
 * The microphone is only on while the button shows "Listening".
 */

const MUTE_KEY = "jm_jarvis_mute";
const MAX_SECONDS = 30;

type Answer = { question: string; screen: string; spoken: string; audio: string | null; voiceError: string | null };
type State = "idle" | "asking" | "listening" | "thinking";

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

export function JarvisTalk() {
  const [state, setState] = useState<State>("idle");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [muted, setMuted] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<number | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  // Refs, not state, for anything a callback checks later: a reply that arrives after
  // Mute was pressed, or after leaving the page, must see the current value.
  const busy = useRef(false);
  const starting = useRef(false);
  const mounted = useRef(false);
  const mutedNow = useRef(false);
  const request = useRef<AbortController | null>(null);
  /** Set when a recording is thrown away (page left), so it is never sent. */
  const discard = useRef(false);

  useEffect(() => {
    mounted.current = true;
    try {
      const m = window.localStorage.getItem(MUTE_KEY) === "1";
      mutedNow.current = m;
      setMuted(m);
    } catch {}
    return () => {
      mounted.current = false;
      discard.current = true;
      stopListening();
      stopMic();
      request.current?.abort();
      player.current?.pause();
      player.current = null;
    };
  }, []);

  function stopMic() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  /** Play an answer: only one at a time, never when muted or after leaving the page. */
  function play(a: Answer | null) {
    player.current?.pause();
    player.current = null;
    setBlocked(false);
    if (!a?.audio || mutedNow.current || !mounted.current) return;
    const el = new Audio(`data:audio/mpeg;base64,${a.audio}`);
    player.current = el;
    el.play().catch(() => {
      if (mounted.current && player.current === el) setBlocked(true);
    });
  }

  async function send(body: FormData) {
    // One thing at a time: not while the mic is being set up or recording.
    if (busy.current || starting.current || recorder.current || !mounted.current) return;
    busy.current = true;
    const ctrl = new AbortController();
    request.current = ctrl;
    setState("thinking");
    setError(null);
    try {
      const res = await fetch("/jarvis", { method: "POST", body, signal: ctrl.signal });
      const json = (await res.json().catch(() => ({}))) as Partial<Answer> & { error?: string };
      if (!mounted.current) return;
      if (!res.ok || json.error) {
        setError(json.error || "Jarvis didn't answer. Try again.");
        return;
      }
      const a: Answer = {
        question: json.question ?? "",
        screen: json.screen ?? "",
        spoken: json.spoken ?? "",
        audio: json.audio ?? null,
        voiceError: json.voiceError ?? null,
      };
      setAnswer(a);
      play(a);
    } catch {
      if (mounted.current) setError("Couldn't reach Job Manager. Check the connection.");
    } finally {
      busy.current = false;
      if (request.current === ctrl) request.current = null;
      if (mounted.current) setState("idle");
    }
  }

  async function startListening() {
    // Taken right away, before the browser asks about the mic, so a double tap can't open two recordings.
    if (busy.current || starting.current || recorder.current) return;
    starting.current = true;
    setState("asking");
    setError(null);
    player.current?.pause();
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        setError("This browser can't record. Type the question below.");
        setState("idle");
        return;
      }
      let mic: MediaStream;
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        if (mounted.current) {
          setError("Microphone is blocked. Allow it in the browser, or type the question below.");
          setState("idle");
        }
        return;
      }
      if (!mounted.current || busy.current) {
        // Left the page while the browser was asking: turn the mic straight back off.
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = mic;
      const mime = pickMime();
      const rec = new MediaRecorder(mic, mime ? { mimeType: mime } : undefined);
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      rec.onstop = () => {
        mic.getTracks().forEach((t) => t.stop());
        if (stream.current === mic) stopMic();
        if (discard.current || !mounted.current) return;
        const blob = new Blob(parts, { type: rec.mimeType || mime || "audio/webm" });
        if (blob.size < 1000) {
          setState("idle");
          setError("That was too short. Tap, ask, then tap again.");
          return;
        }
        const fd = new FormData();
        fd.append("audio", blob);
        void send(fd);
      };
      recorder.current = rec;
      discard.current = false;
      rec.start();
      setSeconds(0);
      setState("listening");
      const began = Date.now();
      timer.current = window.setInterval(() => {
        const s = Math.floor((Date.now() - began) / 1000);
        setSeconds(s);
        if (s >= MAX_SECONDS) stopListening();
      }, 250);
    } finally {
      starting.current = false;
    }
  }

  function stopListening() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    const rec = recorder.current;
    recorder.current = null;
    if (rec && rec.state !== "inactive") rec.stop();
  }

  function askTyped(e: React.FormEvent) {
    e.preventDefault();
    const q = typed.trim();
    if (!q) return;
    const fd = new FormData();
    fd.append("text", q);
    setTyped("");
    void send(fd);
  }

  function toggleMute() {
    const next = !mutedNow.current;
    mutedNow.current = next;
    setMuted(next);
    try {
      window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {}
    if (next) player.current?.pause();
  }

  const mic =
    state === "asking" ? "Allow the microphone…" : state === "listening" ? `Listening… ${MAX_SECONDS - seconds}s · tap to send` : state === "thinking" ? "Thinking…" : "Ask Jarvis";

  return (
    <section className="card jarvis-talk" aria-label="Ask Jarvis">
      <div className="jarvis-row">
        <button
          type="button"
          className={`btn jarvis-mic${state === "listening" ? " on" : ""}`}
          onClick={state === "listening" ? stopListening : startListening}
          disabled={state === "thinking" || state === "asking"}
          aria-pressed={state === "listening"}
        >
          🎙 {mic}
        </button>
        <form onSubmit={askTyped} className="jarvis-typed">
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="…or type a question"
            maxLength={500}
            disabled={state !== "idle"}
            aria-label="Type a question for Jarvis"
          />
          <button type="submit" className="btn" disabled={state !== "idle" || !typed.trim()}>
            Ask
          </button>
        </form>
        <button type="button" className="btn small" onClick={toggleMute} aria-pressed={muted}>
          {muted ? "Unmute" : "Mute"}
        </button>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {answer ? (
        <div className="jarvis-answer">
          {answer.question ? <p className="muted">You: {answer.question}</p> : null}
          <p style={{ whiteSpace: "pre-line" }}>{answer.screen}</p>
          <p className="muted small">
            {answer.audio && !muted ? (
              <button type="button" className="btn small" onClick={() => play(answer)}>
                {blocked ? "▶ Play Jarvis" : "Replay"}
              </button>
            ) : null}
            {answer.voiceError ? <span> {answer.voiceError}</span> : null}
          </p>
        </div>
      ) : (
        <p className="muted small">Ask about your jobs, schedule, list, subs, bids or costs. Jarvis can look things up but can&apos;t change anything.</p>
      )}
    </section>
  );
}
