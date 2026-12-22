"use client";

import { useEffect, useRef, useState } from "react";
import {
  browserTabLock,
  CANT_LISTEN,
  crossTabSpeaking,
  onDeviceRecognition,
  SIGNED_OUT,
  sessionVerdict,
  WakeListener,
  type SessionVerdict,
  type WakeStatus,
} from "@/lib/jarvis/wake";

/*
 * Talk to Jarvis (owner only, on Today). Tap the mic, ask, tap again (or it stops
 * itself after 30 seconds). Or type the question. Jarvis answers on screen and
 * says a short version in the Jarvis voice. Only one answer plays at a time;
 * Mute stops it speaking on this device; Replay plays the last answer again.
 * The microphone is only on while the button shows "Listening".
 *
 * "Hey Jarvis" (off until the owner turns it on, remembered per user on this
 * device): while Today is open and in front, the browser listens on the device
 * for "Hey Jarvis, <question>" and asks the question as if it were typed. It
 * holds off while recording, thinking or talking, so Jarvis can't hear himself.
 */

const MUTE_KEY = "jm_jarvis_mute";
const WAKE_KEY = "jm_hey_jarvis:";
/** Who-is-signed-in checks for Hey Jarvis: give up after, retry after, and check this often while on. */
const SESSION_TIMEOUT_MS = 10_000;
const SESSION_RETRY_MS = 30_000;
const SESSION_EVERY_MS = 2 * 60_000;
const MAX_SECONDS = 30;
/** Tap-to-ask examples, also what to say after "Hey Jarvis". Sent as typed questions. */
const SAMPLES = ["Status report", "What's on this week?", "What's running late?", "Bills and bids waiting on me", "Where's the money on each job?"];

type Answer = { question: string; screen: string; spoken: string; audio: string | null; voiceError: string | null };
type State = "idle" | "asking" | "listening" | "thinking";

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

export function JarvisTalk({ ownerId }: { ownerId: string }) {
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
  /** The answer audio that is playing now; Hey Jarvis waits until it's done. */
  const speaking = useRef<HTMLAudioElement | null>(null);
  const wake = useRef<WakeListener | null>(null);
  const talk = useRef<ReturnType<typeof crossTabSpeaking> | null>(null);
  const session = useRef<{ check: (wait: boolean) => void; cancel: () => void } | null>(null);
  const wakeKey = WAKE_KEY + ownerId;
  const [wakeOn, setWakeOn] = useState(false);
  const [wakeStatus, setWakeStatus] = useState<WakeStatus>("off");
  const [wakeNote, setWakeNote] = useState<string | null>(null);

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
      speaking.current = null;
    };
  }, []);

  // Hey Jarvis: one listener for the life of the card. Nothing listens until it's switched on.
  // The saved switch is shared by this owner's tabs: turning it off in one turns it off in all,
  // and every start checks it again.
  useEffect(() => {
    const key = wakeKey;
    const w = new WakeListener({
      Recognition: onDeviceRecognition(window),
      lock: browserTabLock(),
      allowed: () => recall(key),
      onQuestion: (q) => {
        const fd = new FormData();
        fd.append("text", q);
        void send(fd);
      },
      onStatus: (s) => {
        if (mounted.current) setWakeStatus(s);
      },
      onFatal: (message) => endWake(message),
    });
    wake.current = w;
    // Jarvis talking in another tab must not be heard here.
    const others = crossTabSpeaking((on) => w.setHold("other-tab-talking", on));
    talk.current = others;
    const turnOn = () => {
      setWakeOn(true);
      // No tap here, so no download: only start if the browser can already listen on the device.
      void w.enable({ install: false }).then((r) => {
        if (!mounted.current || wake.current !== w || r === "on" || r === "cancelled") return;
        setWakeOn(false);
        setWakeNote(r === "needs-tap" ? "Turn Hey Jarvis back on to finish setting it up." : CANT_LISTEN);
      });
    };

    // Who is signed in here now? Checked when this tab comes back, when Hey Jarvis is turned on
    // here or in another tab, after a question is refused, and every few minutes while on.
    // A waiting check pauses listening (and gives up the tab lock) until it answers; Hey Jarvis
    // turns off only on a clear "signed out" or "someone else", never on "couldn't tell".
    let check = 0;
    let probe: AbortController | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const cancelCheck = () => {
      check++;
      probe?.abort();
      probe = null;
      if (retry) clearTimeout(retry);
      retry = null;
    };
    const checkSession = async (wait: boolean) => {
      if (!recall(key)) return;
      if (wait) {
        cancelCheck();
        w.setVerified(false);
      } else if (probe || retry) return; // a waiting check is already out
      const n = ++check;
      const ctl = new AbortController();
      probe = ctl;
      const timeout = setTimeout(() => ctl.abort(), SESSION_TIMEOUT_MS);
      let verdict: SessionVerdict = "unknown";
      try {
        const res = await fetch("/jarvis/wake", { cache: "no-store", redirect: "manual", signal: ctl.signal });
        verdict = await sessionVerdict(res, ownerId);
      } catch {
      } finally {
        clearTimeout(timeout);
      }
      if (n !== check || wake.current !== w) return;
      probe = null;
      if (verdict === "out") return endWake(SIGNED_OUT);
      if (verdict === "in") return w.setVerified(true);
      if (wait) retry = setTimeout(() => void checkSession(true), SESSION_RETRY_MS);
    };
    const guard = {
      check: (wait: boolean) => void checkSession(wait),
      cancel: () => {
        cancelCheck();
        w.setVerified(true);
      },
    };
    session.current = guard;
    const every = setInterval(() => {
      if (document.visibilityState === "visible" && recall(key) && w.status !== "off") void checkSession(false);
    }, SESSION_EVERY_MS);
    const shown = () => {
      const visible = document.visibilityState === "visible";
      w.setVisible(visible);
      if (visible) void checkSession(true);
    };
    const hidden = () => {
      w.setVisible(false);
      others.announce(false);
    };
    const changed = (e: StorageEvent) => {
      if (e.key !== key && e.key !== null) return;
      if (!recall(key)) {
        cancelCheck();
        w.setVerified(true);
        w.disable();
        setWakeOn(false);
      } else {
        void checkSession(true);
        turnOn();
      }
    };
    // Signing out from this page turns Hey Jarvis off in every tab.
    const signingOut = (e: Event) => {
      const f = e.target as HTMLFormElement | null;
      if (f?.getAttribute?.("action") === "/auth/signout") {
        remember(key, false);
        w.destroy();
      }
    };
    w.setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("pagehide", hidden);
    window.addEventListener("pageshow", shown);
    window.addEventListener("storage", changed);
    document.addEventListener("submit", signingOut, true);
    holdWake();
    if (recall(key)) turnOn();
    return () => {
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("pagehide", hidden);
      window.removeEventListener("pageshow", shown);
      window.removeEventListener("storage", changed);
      document.removeEventListener("submit", signingOut, true);
      clearInterval(every);
      cancelCheck();
      if (session.current === guard) session.current = null;
      w.destroy();
      others.close();
      if (wake.current === w) wake.current = null;
      if (talk.current === others) talk.current = null;
    };
    // send, holdWake and endWake only read refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wakeKey]);

  /**
   * Tell Hey Jarvis (here and in other tabs) whether the mic is needed elsewhere or
   * Jarvis is busy or talking. Call after any of those change.
   */
  function holdWake() {
    talk.current?.announce(speaking.current !== null);
    wake.current?.setHold("busy", busy.current || starting.current || recorder.current !== null || speaking.current !== null);
  }

  /** Turn Hey Jarvis off here and in this owner's other tabs, with a reason on screen. */
  function endWake(message: string | null) {
    remember(wakeKey, false);
    session.current?.cancel();
    wake.current?.disable();
    if (!mounted.current) return;
    setWakeOn(false);
    setWakeNote(message);
  }

  async function toggleWake() {
    const w = wake.current;
    if (!w) return;
    setWakeNote(null);
    if (wakeOn) return endWake(null);
    // Saved first: every start checks it.
    setWakeOn(true);
    remember(wakeKey, true);
    // This tab may have sat open across a sign-out: check who's signed in before it listens.
    session.current?.check(true);
    const r = await w.enable({ install: true });
    if (r === "on" || r === "cancelled" || wake.current !== w) return;
    endWake(CANT_LISTEN);
  }

  function stopMic() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  /** Play an answer: only one at a time, never when muted or after leaving the page. */
  function play(a: Answer | null) {
    speaking.current = null;
    player.current?.pause();
    player.current = null;
    setBlocked(false);
    if (!a?.audio || mutedNow.current || !mounted.current) return holdWake();
    const el = new Audio(`data:audio/mpeg;base64,${a.audio}`);
    player.current = el;
    // Hold Hey Jarvis from before the first sound until this answer ends, fails or is stopped.
    speaking.current = el;
    holdWake();
    const done = () => {
      if (speaking.current !== el) return;
      speaking.current = null;
      holdWake();
    };
    el.addEventListener("ended", done);
    el.addEventListener("pause", done);
    el.addEventListener("error", done);
    el.play().catch(() => {
      done();
      if (mounted.current && player.current === el) setBlocked(true);
    });
  }

  async function send(body: FormData) {
    // One thing at a time: not while the mic is being set up or recording.
    if (busy.current || starting.current || recorder.current || !mounted.current) return;
    busy.current = true;
    holdWake();
    const ctrl = new AbortController();
    request.current = ctrl;
    setState("thinking");
    setError(null);
    try {
      const res = await fetch("/jarvis", { method: "POST", body, signal: ctrl.signal });
      const json = (await res.json().catch(() => ({}))) as Partial<Answer> & { error?: string };
      if (!mounted.current) return;
      if (res.redirected) {
        // Sent to the login page: signed out (in another tab, or the session ran out).
        if (recall(wakeKey)) endWake(SIGNED_OUT);
        setError("You're signed out. Sign in again to ask Jarvis.");
        return;
      }
      // Refused as not the owner: maybe signed out or someone else, maybe a hiccup. Check before listening on.
      if ((res.status === 401 || res.status === 404) && recall(wakeKey)) session.current?.check(true);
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
      holdWake();
    }
  }

  async function startListening() {
    // Taken right away, before the browser asks about the mic, so a double tap can't open two recordings.
    if (busy.current || starting.current || recorder.current) return;
    starting.current = true;
    holdWake();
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
      holdWake();
    }
  }

  function stopListening() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    const rec = recorder.current;
    recorder.current = null;
    if (rec && rec.state !== "inactive") rec.stop();
    holdWake();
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

  /** A sample question: asked like a typed one. send() refuses it while the mic is recording or Jarvis is busy. */
  function askSample(q: string) {
    if (state !== "idle") return;
    const fd = new FormData();
    fd.append("text", q);
    void send(fd);
  }

  function toggleMute() {
    const next = !mutedNow.current;
    mutedNow.current = next;
    setMuted(next);
    try {
      window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {}
    if (next) {
      player.current?.pause();
      speaking.current = null;
      holdWake();
    }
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
      <div className="jarvis-wake">
        <label className="check small">
          <input
            type="checkbox"
            role="switch"
            checked={wakeOn}
            onChange={() => void toggleWake()}
          />
          Hey Jarvis
        </label>
        {wakeOn ? (
          <span className={`small wake-state ${wakeStatus}`} role="status">
            <i className="wake-dot" aria-hidden="true" />
            {wakeLabel(wakeStatus)}
          </span>
        ) : null}
      </div>
      {wakeNote ? <p className="muted small">{wakeNote}</p> : null}
      {state === "idle" ? (
        <div className="jarvis-samples" aria-label="Sample questions">
          <span className="muted small">{wakeOn ? "Say \u201cHey Jarvis,\u201d then one of these, or tap:" : "Try:"}</span>
          {SAMPLES.map((q) => (
            <button key={q} type="button" className="btn small jarvis-sample" onClick={() => askSample(q)}>
              {q}
            </button>
          ))}
        </div>
      ) : null}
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

function remember(key: string, on: boolean) {
  try {
    window.localStorage.setItem(key, on ? "1" : "0");
  } catch {}
}

function recall(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function wakeLabel(s: WakeStatus): string {
  switch (s) {
    case "checking":
      return "Checking this browser…";
    case "installing":
      return "Getting on-device speech ready…";
    case "listening":
      return "Listening for Hey Jarvis";
    case "other-tab":
      return "Listening in another tab";
    case "paused":
      return "Paused";
    default:
      return "Off";
  }
}
