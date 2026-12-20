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
type State = "idle" | "listening" | "thinking";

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
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<number | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    try {
      setMuted(window.localStorage.getItem(MUTE_KEY) === "1");
    } catch {}
    return () => {
      stopMic();
      player.current?.pause();
    };
  }, []);

  function stopMic() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  function play(a: Answer | null) {
    player.current?.pause();
    player.current = null;
    setBlocked(false);
    if (!a?.audio || muted) return;
    const el = new Audio(`data:audio/mpeg;base64,${a.audio}`);
    player.current = el;
    el.play().catch(() => setBlocked(true));
  }

  async function send(body: FormData) {
    if (busy.current) return;
    busy.current = true;
    setState("thinking");
    setError(null);
    try {
      const res = await fetch("/jarvis", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as Partial<Answer> & { error?: string };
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
      setError("Couldn't reach Job Manager. Check the connection.");
    } finally {
      busy.current = false;
      setState("idle");
    }
  }

  async function startListening() {
    if (busy.current || state !== "idle") return;
    setError(null);
    player.current?.pause();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser can't record. Type the question below.");
      return;
    }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone is blocked. Allow it in the browser, or type the question below.");
      return;
    }
    const mime = pickMime();
    const rec = new MediaRecorder(stream.current, mime ? { mimeType: mime } : undefined);
    chunks.current = [];
    rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
    rec.onstop = () => {
      stopMic();
      const blob = new Blob(chunks.current, { type: rec.mimeType || mime || "audio/webm" });
      chunks.current = [];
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
    rec.start();
    setSeconds(0);
    setState("listening");
    const began = Date.now();
    timer.current = window.setInterval(() => {
      const s = Math.floor((Date.now() - began) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS) stopListening();
    }, 250);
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
    const next = !muted;
    setMuted(next);
    try {
      window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {}
    if (next) player.current?.pause();
  }

  const mic =
    state === "listening" ? `Listening… ${MAX_SECONDS - seconds}s · tap to send` : state === "thinking" ? "Thinking…" : "Ask Jarvis";

  return (
    <section className="card jarvis-talk" aria-label="Ask Jarvis">
      <div className="jarvis-row">
        <button
          type="button"
          className={`btn jarvis-mic${state === "listening" ? " on" : ""}`}
          onClick={state === "listening" ? stopListening : startListening}
          disabled={state === "thinking"}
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
