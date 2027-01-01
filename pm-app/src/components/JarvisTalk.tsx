"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { isStatusReport, readEvents, type JarvisDone, type JarvisEvent } from "@/lib/jarvis/events";
import type { Mood } from "@/lib/jarvis/report";
import { JarvisOrb, type OrbState } from "./JarvisOrb";
import { JarvisStage, type StagePanel } from "./JarvisStage";
import { carriedNow, carryOn, onCarry, stopCarried } from "./jarvis-carry";
import { cue } from "./jarvis-sound";
import { takeFloor } from "./jarvis-floor";
import { OPEN_BRIEFING } from "./JarvisBriefing";
import {
  browserTabLock,
  CANT_LISTEN,
  ONLINE_NOTE,
  WAKE_WINDOW_MS,
  anyRecognition,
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
const OPEN_KEY = "jm_jarvis_open";
/** Tap-to-ask examples, also what to say after "Hey Jarvis". Sent as typed questions. */
const SAMPLES = [
  "Status report",
  "Any storms this week?",
  "How's the wind?",
  "What's on this week?",
  "What's running late?",
  "Bills and bids waiting on me",
  "What am I forgetting?",
  "Introduce yourself",
];

type Answer = {
  question: string;
  screen: string;
  spoken: string;
  audio: string | null;
  voiceError: string | null;
  did: string[];
  mood: Mood | null;
  /** When it was answered (Alaska), so a fresh report is never mistaken for the last one. */
  at: string;
};
type State = "idle" | "asking" | "listening" | "thinking";

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

export type DeckStats = { jobs: number; late: number; bills: number };
type Wx = {
  place: string;
  tempF: number | null;
  wind: { text: string; source: string } | null;
  windPeak: string | null;
  alert: string | null;
};

export function JarvisTalk({
  ownerId,
  stats,
  children,
}: {
  ownerId: string;
  stats?: DeckStats;
  /** Sits on the strip next to Open (the daily log button). */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const [state, setState] = useState<State>("idle");
  const [heard, setHeard] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [muted, setMuted] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [talking, setTalking] = useState(false);
  const [voice, setVoice] = useState<HTMLAudioElement | null>(null);
  const [stage, setStage] = useState(false);
  const [sheet, setSheet] = useState(false);
  /** One strip until it's opened; this device remembers which. */
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(recall(OPEN_KEY)), []);
  const toggleOpen = () => {
    remember(OPEN_KEY, !open);
    setOpen(!open);
  };
  const [wx, setWx] = useState<Wx | null>(null);
  const holdStart = useRef(0);
  const stopWhenReady = useRef(false);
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
  /** He's already talking and only the screen part is still coming: a new question may cut in. */
  const spoke = useRef(false);
  /** The full screen was closed while he was still working: the answer stays on the deck. */
  const waved = useRef(false);
  /** Set when a recording is thrown away (page left), so it is never sent. */
  const discard = useRef(false);
  /** The answer audio that is playing now; Hey Jarvis waits until it's done. */
  const speaking = useRef<HTMLAudioElement | null>(null);
  const wake = useRef<WakeListener | null>(null);
  const talk = useRef<ReturnType<typeof crossTabSpeaking> | null>(null);
  const session = useRef<{
    check: (wait: boolean) => void;
    cancel: () => void;
  } | null>(null);
  const wakeKey = WAKE_KEY + ownerId;
  const [wakeOn, setWakeOn] = useState(false);
  const [wakeStatus, setWakeStatus] = useState<WakeStatus>("off");
  const [wakeNote, setWakeNote] = useState<string | null>(null);
  const [wakeOnline, setWakeOnline] = useState(false);
  const [wakeHeard, setWakeHeard] = useState(false);
  const heardTimer = useRef<number | null>(null);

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
      // Leaving Today mid-answer: he keeps talking (a bar with Stop shows on the next page).
      if (!mutedNow.current) carryOn(player.current);
      else player.current?.pause();
      player.current = null;
      speaking.current = null;
    };
  }, []);

  // The weather readout on the deck (free, from the National Weather Service).
  useEffect(() => {
    let gone = false;
    fetch("/jarvis/weather", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((w) => {
        if (!gone && w && !w.error) setWx(w as Wx);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);

  // Hey Jarvis: one listener for the life of the card. Nothing listens until it's switched on.
  // The saved switch is shared by this owner's tabs: turning it off in one turns it off in all,
  // and every start checks it again.
  useEffect(() => {
    const key = wakeKey;
    const w = new WakeListener({
      Recognition: onDeviceRecognition(window),
      Online: anyRecognition(window),
      lock: browserTabLock(),
      allowed: () => recall(key),
      onWake: () => {
        // "Hey Jarvis" on its own: chime and show he's waiting for the question.
        cue("listen");
        if (!mounted.current) return;
        setWakeHeard(true);
        if (heardTimer.current) window.clearTimeout(heardTimer.current);
        heardTimer.current = window.setTimeout(
          () => setWakeHeard(false),
          WAKE_WINDOW_MS,
        );
      },
      onQuestion: (q) => {
        if (heardTimer.current) window.clearTimeout(heardTimer.current);
        setWakeHeard(false);
        const fd = new FormData();
        fd.append("text", q);
        void send(fd);
      },
      onStatus: (s) => {
        if (!mounted.current) return;
        setWakeStatus(s);
        setWakeOnline(w.isOnline);
      },
      onFatal: (message) => endWake(message),
    });
    wake.current = w;
    // Jarvis talking in another tab must not be heard here.
    const others = crossTabSpeaking((on) => w.setHold("other-tab-talking", on));
    // An answer still playing from before a page change must not be heard either.
    const offCarry = onCarry((el) => w.setHold("carried-answer", !!el));
    if (carriedNow()) w.setHold("carried-answer", true);
    talk.current = others;
    const turnOn = () => {
      setWakeOn(true);
      // No tap here, so no download: only start if the browser can already listen on the device.
      void w.enable({ install: false }).then((r) => {
        if (
          !mounted.current ||
          wake.current !== w ||
          r === "on" ||
          r === "cancelled"
        )
          return;
        setWakeOn(false);
        setWakeNote(
          r === "needs-tap"
            ? "Turn Hey Jarvis back on to finish setting it up."
            : CANT_LISTEN,
        );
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
        const res = await fetch("/jarvis/wake", {
          cache: "no-store",
          redirect: "manual",
          signal: ctl.signal,
        });
        verdict = await sessionVerdict(res, ownerId);
      } catch {
      } finally {
        clearTimeout(timeout);
      }
      if (n !== check || wake.current !== w) return;
      probe = null;
      if (verdict === "out") return endWake(SIGNED_OUT);
      if (verdict === "in") return w.setVerified(true);
      if (wait)
        retry = setTimeout(() => void checkSession(true), SESSION_RETRY_MS);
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
      if (
        document.visibilityState === "visible" &&
        recall(key) &&
        w.status !== "off"
      )
        void checkSession(false);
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
      offCarry();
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
    wake.current?.setHold(
      "busy",
      busy.current ||
        starting.current ||
        recorder.current !== null ||
        speaking.current !== null,
    );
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

  // While he's being asked or is thinking, nothing starts by itself and any other voice stops.
  useEffect(() => {
    if (state === "idle") return;
    return takeFloor(() => {});
  }, [state]);

  /** Play an answer: only one at a time, never when muted or after leaving the page. */
  function play(a: Answer | null) {
    speaking.current = null;
    player.current?.pause();
    player.current = null;
    stopCarried();
    setBlocked(false);
    setTalking(false);
    if (!a?.audio || mutedNow.current || !mounted.current) return holdWake();
    const el = new Audio(`data:audio/mpeg;base64,${a.audio}`);
    player.current = el;
    setVoice(el);
    el.addEventListener("playing", () => {
      if (mounted.current && player.current === el) setTalking(true);
    });
    // Hold Hey Jarvis from before the first sound until this answer ends, fails or is stopped.
    speaking.current = el;
    holdWake();
    // Held until this answer ends or stops, also after leaving the page (jarvis-carry).
    const release = takeFloor(() => el.pause());
    const done = () => {
      release();
      if (mounted.current && player.current === el) setTalking(false);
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

  /** A new question while only the last answer's screen part is still coming: drop the rest of it. */
  function cutIn() {
    if (!spoke.current) return;
    spoke.current = false;
    const old = request.current;
    request.current = null;
    busy.current = false;
    old?.abort();
  }

  /** A click must never look ignored: the last answer goes away, and a status report opens its screen at once. */
  function clearFor(body: FormData) {
    const text = body.get("text");
    waved.current = false;
    setAnswer(null);
    setVoice(null);
    setSheet(false);
    setStage(typeof text === "string" && isStatusReport(text));
  }

  async function send(body: FormData) {
    cutIn();
    // One thing at a time: not while the mic is being set up or recording.
    if (
      busy.current ||
      starting.current ||
      recorder.current ||
      !mounted.current
    )
      return;
    busy.current = true;
    holdWake();
    const ctrl = new AbortController();
    request.current = ctrl;
    clearFor(body);
    let answered = false;
    setState("thinking");
    setError(null);
    setHeard("");
    cue("sent");
    try {
      const res = await fetch("/jarvis", {
        method: "POST",
        headers: { accept: "application/x-ndjson" },
        body,
        signal: ctrl.signal,
      });
      if (!mounted.current) return;
      if (res.redirected) {
        // Sent to the login page: signed out (in another tab, or the session ran out).
        if (recall(wakeKey)) endWake(SIGNED_OUT);
        setError("You're signed out. Sign in again to ask Jarvis.");
        return;
      }
      // Refused as not the owner: maybe signed out or someone else, maybe a hiccup. Check before listening on.
      if ((res.status === 401 || res.status === 404) && recall(wakeKey))
        session.current?.check(true);
      if (!res.ok || !res.body) {
        const json = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        cue("error");
        setError(json.error || "Jarvis didn't answer. Try again.");
        return;
      }
      // The answer comes in pieces: what he heard, his voice, then the full answer.
      let ended = false;
      let early: Answer | null = null;
      await readEvents(res.body, (e: JarvisEvent) => {
        if (!mounted.current || request.current !== ctrl) return;
        if (e.type === "heard") setHeard(e.question);
        else if (e.type === "voice") {
          early = {
            question: e.question,
            screen: e.spoken,
            spoken: e.spoken,
            audio: e.audio,
            voiceError: null,
            did: [],
            mood: null,
            at: clockNow(),
          };
          answered = true;
          setAnswer(early);
          spoke.current = true;
          setState("idle");
          play(early);
        } else if (e.type === "error") {
          ended = true;
          cue("error");
          setError(e.error);
        } else {
          ended = true;
          answered = true;
          finished(e, early);
        }
      });
      if (!ended && mounted.current && request.current === ctrl) {
        cue("error");
        setError("Jarvis was cut off. Try again.");
      }
    } catch {
      if (mounted.current && request.current === ctrl) {
        cue("error");
        setError("Couldn't reach Job Manager. Check the connection.");
      }
    } finally {
      // Unless a newer question has taken over.
      if (request.current === ctrl) {
        request.current = null;
        busy.current = false;
        spoke.current = false;
        if (mounted.current) {
          setState("idle");
          if (!answered) setStage(false); // the reason shows on the deck
        }
        holdWake();
      }
    }
  }

  /** The full answer is in. early: the voice already playing for it, if any. */
  function finished(e: JarvisDone, early: Answer | null) {
    if (e.briefing) {
      window.dispatchEvent(new Event(OPEN_BRIEFING));
      return;
    }
    const a: Answer = {
      question: e.question,
      screen: e.screen,
      spoken: e.spoken,
      audio: e.audio ?? early?.audio ?? null,
      voiceError: e.voiceError,
      did: e.did,
      mood: e.mood,
      at: early?.at ?? clockNow(),
    };
    setAnswer(a);
    setSheet(true);
    // Long reports go full screen; a short answer stays on the deck.
    if (!waved.current && (a.mood || /catch me up|weekly update/i.test(a.question))) setStage(true);
    if (!a.audio || mutedNow.current) cue("answer");
    // Already talking: leave it playing.
    if (e.audio || !early) play(a);
    // List changes show on Today straight away; an opened page keeps his voice going.
    if (e.open && e.open !== window.location.pathname) router.push(e.open);
    else if (e.did.length) router.refresh();
  }

  async function startListening() {
    cutIn();
    // Taken right away, before the browser asks about the mic, so a double tap can't open two recordings.
    if (busy.current || starting.current || recorder.current) return;
    starting.current = true;
    holdWake();
    setState("asking");
    setError(null);
    player.current?.pause();
    try {
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      ) {
        setError("This browser can't record. Type the question below.");
        setState("idle");
        return;
      }
      let mic: MediaStream;
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        if (mounted.current) {
          setError(
            "Microphone is blocked. Allow it in the browser, or type the question below.",
          );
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
        const blob = new Blob(parts, {
          type: rec.mimeType || mime || "audio/webm",
        });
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
      cue("listen");
      if (stopWhenReady.current) {
        // Hold-to-talk was already let go while the mic was starting.
        stopWhenReady.current = false;
        window.setTimeout(stopListening, 600);
      }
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
    // Not a save: SubmitGuard would hold this form for 20 seconds, losing a quick second question.
    e.stopPropagation();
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

  const closeStage = useCallback(() => {
    waved.current = busy.current;
    setStage(false);
  }, []);

  function toggleMute() {
    const next = !mutedNow.current;
    mutedNow.current = next;
    setMuted(next);
    try {
      window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {}
    if (next) {
      stopCarried();
      player.current?.pause();
      speaking.current = null;
      holdWake();
    }
  }

  const orb: OrbState =
    state === "listening" ||
    state === "asking" ||
    (wakeHeard && state === "idle")
      ? "listening"
      : state === "thinking"
        ? "thinking"
        : talking
          ? "speaking"
          : muted
            ? "muted"
            : "idle";
  const label =
    state === "asking"
      ? "Allow the microphone"
      : state === "listening"
        ? `Listening · ${MAX_SECONDS - seconds}s`
        : state === "thinking"
          ? "Working"
          : talking
            ? "Speaking"
            : wakeHeard
              ? "Heard you, go ahead"
              : muted
                ? "Muted"
                : "Standing by";
  const caption =
    wakeHeard && state === "idle"
      ? "Yes, sir?"
      : state === "listening"
        ? "I\u2019m listening, sir."
        : state === "thinking"
          ? heard
            ? `\u201c${heard}\u201d`
            : "One moment, sir."
          : answer?.spoken || answer?.screen.split("\n")[0] || error || greeting();
  const micText =
    state === "listening"
      ? "Send"
      : state === "thinking"
        ? "Working…"
        : state === "asking"
          ? "Allow mic…"
          : talking
            ? "Stop"
            : "Talk";
  const lines = answer
    ? [...answer.did.map((d) => `\u2713 ${d}`), ...answer.screen.split("\n")]
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  /** The ring and the Talk button: tap to start, tap to send; while Jarvis talks, tap to stop him. */
  function onTalk() {
    if (talking) {
      player.current?.pause();
      return;
    }
    if (state === "listening") stopListening();
    else if (state === "idle") void startListening();
  }

  // Phone: hold the button to talk, let go to send. A quick tap works like Talk.
  function holdDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    holdStart.current = Date.now();
    stopWhenReady.current = false;
    if (talking) return player.current?.pause();
    if (state === "idle") void startListening();
  }
  function holdUp() {
    const held = Date.now() - holdStart.current;
    holdStart.current = 0;
    if (held < 400) return; // a tap: keep listening until the next tap
    if (recorder.current) stopListening();
    else if (starting.current) stopWhenReady.current = true;
  }

  const stagePanels: StagePanel[] = lines.slice(0, answer?.mood ? 9 : 6).map((l, i) => {
    const [head, ...rest] = l.replace(/^[-•*]\s*/, "").split(/:\s+/);
    return rest.length && head.length < 40
      ? {
          key: String(i),
          label: head.toUpperCase(),
          value: rest.join(": "),
          match: REPORT_WORDS[head] ?? wordMatch(head),
          tone: head === "Storm watch" ? "warn" : undefined,
        }
      : {
          key: String(i),
          label: `${i + 1}`,
          value: l.replace(/^[-•*]\s*/, ""),
        };
  });

  // The same Talk button and question box, on the strip and on the open deck.
  const ask = (
    <>
      <button
        type="button"
        className={`jv-sq is-gold jv-talk${state === "listening" ? " is-live" : ""}`}
        onClick={onTalk}
        disabled={state === "thinking" || state === "asking"}
        aria-pressed={state === "listening"}
      >
        {micText}
      </button>
      <form onSubmit={askTyped} className="jv-typed">
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="…or type a question"
          maxLength={500}
          disabled={state !== "idle"}
          aria-label="Type a question for Jarvis"
        />
        <button
          type="submit"
          className="jv-sq"
          disabled={state !== "idle" || !typed.trim()}
        >
          Ask
        </button>
      </form>
    </>
  );
  const wakeBadge = wakeOn ? (
    <span className={`jv-mono wake-state ${wakeStatus}`}>
      <i className="wake-dot" aria-hidden="true" />
      {wakeLabel(wakeStatus).toUpperCase()}
    </span>
  ) : null;

  return (
    <>
      <section className={`jv-strip${open ? " is-open" : ""}`} aria-label="Jarvis" data-jarvis-ignore>
        {open ? null : (
          <>
            <button type="button" className="jv-strip-orb" onClick={onTalk} disabled={state === "thinking" || state === "asking"} aria-label={talking ? "Stop Jarvis" : "Talk to Jarvis"}>
              <JarvisOrb state={orb} size={48} audio={voice} />
            </button>
            <div className="jv-strip-text">
              <span className={`jv-mono jv-state-${orb}`} role="status">
                JARVIS{orb === "idle" ? "" : ` \u00b7 ${label.toUpperCase()}`}
              </span>
              <Link href="/wind">
                {wx?.tempF != null ? `${wx.tempF}\u00b0` : "Weather"}
                {wx?.wind ? ` \u00b7 wind ${wx.wind.text.toLowerCase()}` : ""}
              </Link>
              {wx?.alert ? <em>{wx.alert}</em> : null}
            </div>
            {ask}
          </>
        )}
        <div className="jv-strip-end">
          {children}
          <button type="button" className="jv-sq" onClick={toggleOpen} aria-expanded={open}>
            {open ? "Close Jarvis \u25b4" : "Open Jarvis \u25be"}
          </button>
        </div>
        {/* Trouble, or a live microphone, shows even while he's folded up. */}
        {!open && (wakeOn || error || wakeNote) ? (
          <div className="jv-strip-note">
            {wakeBadge}
            {error ? <span className="jv-err">{error}</span> : null}
            {wakeNote ? <span>{wakeNote}</span> : null}
          </div>
        ) : null}
      </section>
      {open ? (
      <section className={`jv-deck${answer?.mood ? ` lv-${answer.mood.level}` : ""}`} aria-label="Ask Jarvis" data-jarvis-ignore>
        <button
          type="button"
          className="jv-deck-orb"
          onClick={onTalk}
          disabled={state === "thinking" || state === "asking"}
          aria-label={
            talking
              ? "Stop Jarvis"
              : state === "listening"
                ? "Send the question"
                : "Talk to Jarvis"
          }
        >
          <JarvisOrb state={orb} size={200} audio={voice} />
        </button>
        <div className="jv-deck-main">
          <div className="jv-deck-top">
            <span className={`jv-mono jv-state-${orb}`} role="status">
              JARVIS · {label.toUpperCase()}
            </span>
            {wakeBadge}
          </div>
          <p className="jv-caption">{caption}</p>
          <div className="jv-readouts">
            <div>
              <span className="jv-mono">
                {wx ? wx.place.toUpperCase() : "WEATHER"}
              </span>
              <strong className="tone-cold">
                {wx?.tempF != null ? `${wx.tempF}°` : "–"}
              </strong>
              {wx ? (
                <Link href="/wind" className="jv-wind">
                  {wx.wind ? `Wind ${wx.wind.text}` : wx.windPeak ? `Forecast, strongest hour: ${wx.windPeak}` : "Wind"}
                  {wx.wind ? <small>{wx.wind.source}</small> : null}
                </Link>
              ) : null}
              {wx?.alert ? <em>{wx.alert}</em> : null}
            </div>
            {stats ? (
              <>
                <div>
                  <span className="jv-mono">JOBS ACTIVE</span>
                  <strong>{stats.jobs}</strong>
                </div>
                <div>
                  <span className="jv-mono">RUNNING LATE</span>
                  <strong className={stats.late ? "tone-warn" : ""}>
                    {stats.late}
                  </strong>
                </div>
                <div>
                  <span className="jv-mono">BILLS TO APPROVE</span>
                  <strong className={stats.bills ? "tone-gold" : ""}>
                    {stats.bills}
                  </strong>
                </div>
              </>
            ) : null}
          </div>
          <div className="jv-controls">
            {ask}
            <button
              type="button"
              className="jv-sq"
              onClick={toggleMute}
              aria-pressed={muted}
            >
              {muted ? "Unmute" : "Mute"}
            </button>
          </div>
          <div className="jv-samples" aria-label="Sample questions">
            {SAMPLES.map((q) => (
              <button
                key={q}
                type="button"
                className="jv-sq is-line"
                onClick={() => askSample(q)}
                disabled={state !== "idle"}
              >
                {q}
              </button>
            ))}
            <button
              type="button"
              className="jv-sq is-line"
              onClick={() => window.dispatchEvent(new Event(OPEN_BRIEFING))}
            >
              Morning briefing
            </button>
          </div>
          <div className="jv-wake">
            <label className="jv-switch">
              <input
                type="checkbox"
                role="switch"
                checked={wakeOn}
                onChange={() => void toggleWake()}
              />
              <span>
                {wakeOn
                  ? "Hey Jarvis is on: say \u201cHey Jarvis,\u201d then your question, while Today is open"
                  : "Hey Jarvis (off): switch on to ask hands-free"}
              </span>
            </label>
          </div>
          {wakeOn && wakeOnline ? (
            <p className="jv-note">{ONLINE_NOTE}</p>
          ) : null}
          {wakeNote ? <p className="jv-note">{wakeNote}</p> : null}
          {error && answer ? <p className="jv-note jv-err">{error}</p> : null}
        </div>
      </section>
      ) : null}

      {answer ? (
        <section className="jv-readout" aria-label="Jarvis's answer">
          <div className="jv-readout-top jv-mono">
            <span>
              {answer.question
                ? `YOU ASKED · \u201c${answer.question.toUpperCase()}\u201d · ${answer.at}`
                : "JARVIS"}
            </span>
            <span className="jv-readout-actions">
              {answer.audio && !muted ? (
                <button
                  type="button"
                  className="linklike"
                  onClick={() => play(answer)}
                >
                  {blocked ? "PLAY ▸" : "REPLAY ▸"}
                </button>
              ) : null}
              {lines.length > 1 ? (
                <button
                  type="button"
                  className="linklike"
                  onClick={() => setStage(true)}
                >
                  FULL SCREEN ⤢
                </button>
              ) : null}
            </span>
          </div>
          {lines.map((l, i) => (
            <p key={i} className="jv-readout-row">
              {l}
            </p>
          ))}
          {answer.voiceError ? (
            <p className="jv-note">{answer.voiceError}</p>
          ) : null}
        </section>
      ) : null}

      {/* Phone: hold-to-talk bar above the tabs, and the answer slides up over the page. */}
      {sheet && answer && !stage ? (
        <section className="jv-sheet" aria-label="Jarvis's answer">
          <div className="jv-mono jv-sheet-top">
            <span>
              {answer.question
                ? `YOU ASKED · ${answer.question.toUpperCase()}`
                : "JARVIS"}
            </span>
            <button
              type="button"
              className="jarvis-x"
              onClick={() => setSheet(false)}
              aria-label="Close the answer"
            >
              ✕
            </button>
          </div>
          <p className="jv-sheet-said">{answer.spoken || lines[0]}</p>
          {lines.length > 1 ? (
            <div className="jv-sheet-rows">
              {lines.slice(answer.spoken ? 0 : 1, 6).map((l, i) => (
                <p key={i}>{l}</p>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <div className="jv-dock" data-jarvis-ignore>
        <JarvisOrb state={orb} size={60} audio={voice} />
        <div className="jv-dock-text">
          <span className={`jv-mono jv-state-${orb}`}>
            JARVIS · {label.toUpperCase()}
          </span>
          <span>{caption}</span>
        </div>
        <button
          type="button"
          className={`jv-sq is-gold jv-hold${state === "listening" ? " is-live" : ""}`}
          onPointerDown={holdDown}
          onPointerUp={holdUp}
          onPointerCancel={holdUp}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onTalk();
            }
          }}
          onContextMenu={(e) => e.preventDefault()}
          disabled={state === "thinking" || state === "asking"}
          aria-label={
            state === "listening"
              ? "Let go or tap to send"
              : talking
                ? "Stop Jarvis"
                : "Hold to talk to Jarvis"
          }
        >
          {state === "listening"
            ? "Let go\nto send"
            : talking
              ? "Stop"
              : "Hold\nto talk"}
        </button>
      </div>

      {stage && !answer && state === "thinking" ? (
        <JarvisStage key="working" title="Status report" script="One moment, sir." panels={[]} audio={null} orb="thinking" onClose={closeStage} />
      ) : null}
      {stage && answer ? (
        <JarvisStage
          key="answer"
          title={`${answer.question || "Answer"} · ${answer.at}`}
          script={answer.spoken || answer.screen}
          note={answer.voiceError}
          panels={stagePanels}
          audio={voice}
          orb={orb}
          mood={answer.mood}
          onClose={closeStage}
          controls={
            answer.audio && !muted ? (
              <button
                type="button"
                className="jv-sq"
                onClick={() =>
                  talking ? player.current?.pause() : play(answer)
                }
              >
                {talking ? "Stop" : "Replay"}
              </button>
            ) : null
          }
        />
      ) : null}
    </>
  );
}

/** What he says when he gets to each part of a status report. */
const REPORT_WORDS: Record<string, RegExp> = {
  "Threat level": /threat level/i,
  "Storm watch": /storm|gust|snow|warning|watch|blizzard|advisory/i,
  Weather: /degrees|currently|outside|forecast|weather/i,
  "Week ahead": /rest of the week|later in the week|by the weekend|the week|through (?:mon|tues|wednes|thurs|fri|satur|sun)day/i,
  "Roll call": /roll call|, go\b|have a problem/i,
  Daylight: /daylight|sunlight|solstice/i,
  "Most overdue": /overdue|days? late|weeks? late|days? old/i,
  "Win of the day": /drum ?roll|win of the day/i,
};

/** Lights a panel when Jarvis says its first real word ("Hillside", "Bills"). */
function wordMatch(head: string): RegExp | undefined {
  const w = head.split(/\s+/).find((x) => x.length > 2);
  return w
    ? new RegExp(`\\b${w.replace(/[^A-Za-z0-9]/g, "")}`, "i")
    : undefined;
}

/** "2:31 PM", by the clock in Alaska. */
const clockNow = () => new Date().toLocaleTimeString("en-US", { timeZone: "America/Anchorage", hour: "numeric", minute: "2-digit" });

/** Good morning / afternoon / evening, by the clock in Alaska. */
function greeting(): string {
  const h =
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Anchorage",
        hour: "numeric",
        hour12: false,
      }).format(new Date()),
    ) % 24;
  const part = h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
  return `Good ${part}, sir. What can I do for you?`;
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
