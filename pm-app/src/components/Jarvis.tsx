"use client";

/*
 * Jarvis voice assistant (owner only): the round gold button at the bottom right.
 * Tap it and talk. Jarvis answers out loud in the owner's ElevenLabs voice (or the
 * browser's British voice until that's set up), using live Job Manager data.
 * Tap the button again, press Esc, or start typing to cut him off mid-sentence.
 * After he answers a spoken question he listens again, so it feels like a conversation;
 * say nothing and he stops listening.
 * Hearing uses the browser's own speech recognition (Chrome, Edge, Safari): free, no key.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { STOP_WORDS, sentences } from "@/lib/jarvis/speech";
import { pickVoice } from "./jarvis-voice";
import { GREETING_ENDED, greetingPending } from "./MorningGreeting";
import { WeatherCard } from "./WeatherCard";
import type { BriefingFacts } from "@/lib/jarvis/briefing-text";

type Brief = { day: string; script: string; facts: BriefingFacts; played: boolean; due: boolean };
type BriefState = "none" | "loading" | "ready" | "playing" | "paused" | "done";
const GOOD_MORNING = /^(?:good\s+)?morning[,.!]?\s+jarvis\b|^(?:run|start|play)\s+(?:the\s+|my\s+)?(?:morning\s+)?briefing\b/i;

type Msg = { id: string; role: "user" | "assistant"; content: string; tools?: string[] };
type Mode = "idle" | "listening" | "thinking" | "speaking";

// The browser's speech recognition, which TypeScript doesn't describe yet.
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
function newRecognition(): Recognition | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const R = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return R ? new R() : null;
}

const STATUS: Record<Mode, string> = {
  idle: "Tap the mic and talk, or type below.",
  listening: "Listening…",
  thinking: "Looking into it…",
  speaking: "Speaking. Tap the mic to cut in.",
};

export function Jarvis({ briefingDue = false }: { briefingDue?: boolean }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("idle");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ brain: boolean; voice: boolean } | null>(null);
  const [canHear, setCanHear] = useState(false);
  const [muted, setMuted] = useState(false);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [briefState, setBriefState] = useState<BriefState>("none");
  const [view, setView] = useState<"chat" | "briefing">("chat");

  const recRef = useRef<Recognition | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const talkId = useRef(0); // bumps on every interrupt, so old speech stops cleanly
  const aborts = useRef<AbortController[]>([]);
  const askAbort = useRef<AbortController | null>(null);
  const byVoice = useRef(false); // the last question was spoken, so listen again after answering
  const heard = useRef("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const mutedRef = useRef(false);
  const pausedRef = useRef(false);
  const sendRef = useRef<(text: string) => Promise<void>>(async () => {});
  mutedRef.current = muted;

  useEffect(() => {
    setCanHear(!!newRecognition());
    try {
      setMuted(window.localStorage.getItem("jm_jarvis_muted") === "1");
    } catch {}
  }, []);

  // Load what's switched on and the saved conversation the first time the panel opens.
  useEffect(() => {
    if (!open || status) return;
    fetch("/jarvis/chat")
      .then((r) => r.json())
      .then((d) => {
        setStatus({ brain: !!d.brain, voice: !!d.voice });
        if (Array.isArray(d.history)) setMsgs(d.history);
      })
      .catch(() => setError("Couldn't reach Jarvis."));
  }, [open, status]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [msgs, mode, open]);

  /** Stop talking right now (and any sound still on its way). */
  const hush = useCallback(() => {
    talkId.current++;
    pausedRef.current = false;
    aborts.current.forEach((a) => a.abort());
    aborts.current = [];
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    window.speechSynthesis?.cancel();
  }, []);

  const stopListening = useCallback(() => {
    const r = recRef.current;
    recRef.current = null;
    if (r) {
      r.onend = null;
      r.onresult = null;
      r.onerror = null;
      r.abort();
    }
  }, []);

  /** Speak a reply, sentence by sentence: the first starts while the rest are still being made. */
  const talk = useCallback(
    async (text: string, then: () => void) => {
      hush();
      const id = talkId.current;
      const parts = sentences(text);
      if (!parts.length || mutedRef.current) return then();
      setMode("speaking");
      const done = () => {
        if (talkId.current === id) then();
      };

      if (!status?.voice) {
        // No ElevenLabs yet: the browser's own British voice.
        const s = window.speechSynthesis;
        if (!s) return done();
        const v = pickVoice();
        parts.forEach((p, i) => {
          const u = new SpeechSynthesisUtterance(p);
          if (v) u.voice = v;
          u.lang = v?.lang ?? "en-GB";
          if (i === parts.length - 1) {
            u.onend = done;
            u.onerror = done;
          }
          s.speak(u);
        });
        return;
      }

      const fetchSound = (p: string) => {
        const ac = new AbortController();
        aborts.current.push(ac);
        return fetch("/jarvis/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: p }), signal: ac.signal }).then(async (r) => {
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "The voice failed.");
          return URL.createObjectURL(await r.blob());
        });
      };
      // Ask for the next piece while the current one plays.
      const pending = parts.map(() => null as Promise<string> | null);
      const get = (i: number) => (pending[i] ??= fetchSound(parts[i]));
      const audio = audioRef.current ?? (audioRef.current = new Audio());
      try {
        for (let i = 0; i < parts.length; i++) {
          const url = await get(i);
          if (i + 1 < parts.length) get(i + 1).catch(() => {});
          while (pausedRef.current && talkId.current === id) await new Promise((r) => window.setTimeout(r, 200));
          if (talkId.current !== id) return;
          await new Promise<void>((resolve) => {
            audio.onended = () => resolve();
            audio.onerror = () => resolve();
            audio.src = url;
            audio.volume = 1;
            audio.play().catch(() => resolve());
          });
          URL.revokeObjectURL(url);
          if (talkId.current !== id) return;
        }
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || talkId.current !== id) return;
        setError((e as Error).message);
      }
      done();
    },
    [hush, status?.voice],
  );

  const loadBrief = useCallback(async (fresh = false): Promise<Brief | null> => {
    setBriefState("loading");
    try {
      const r = await fetch(`/jarvis/briefing${fresh ? "?fresh=1" : ""}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "The briefing isn't available.");
      setBrief(d);
      setBriefState("ready");
      return d as Brief;
    } catch (e) {
      setError((e as Error).message);
      setBriefState("none");
      return null;
    }
  }, []);

  /** Play the morning briefing: the arrival sound, then Jarvis reads it out. */
  const startBriefing = useCallback(
    async (b: Brief | null) => {
      if (!b) return;
      stopListening();
      hush();
      setOpen(true);
      setView("briefing");
      setError(null);
      setBriefState("playing");
      if (!b.played) {
        fetch("/jarvis/briefing", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
        setBrief({ ...b, played: true });
      }
      await talk(b.script, () => {
        setBriefState("done");
        setMode("idle");
      });
    },
    [hush, stopListening, talk],
  );

  const pauseBriefing = () => {
    if (briefState === "playing") {
      audioRef.current?.pause();
      window.speechSynthesis?.pause();
      pausedRef.current = true;
      setBriefState("paused");
    } else if (briefState === "paused") {
      void audioRef.current?.play().catch(() => {});
      window.speechSynthesis?.resume();
      pausedRef.current = false;
      setBriefState("playing");
    }
  };

  const skipBriefing = () => {
    hush();
    setMode("idle");
    setBriefState("done");
    fetch("/jarvis/briefing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skipped: true }) }).catch(() => {});
  };

  // The first open of a workday morning: get the briefing ready. It follows the "Good morning"
  // greeting (opening music and voice) when that plays on this device; otherwise it starts on its
  // own if the browser already allows sound, or from the "Start morning briefing" button.
  const briefRef = useRef<Brief | null>(null);
  briefRef.current = brief;
  const afterGreeting = useRef(false);
  const startRef = useRef(startBriefing);
  startRef.current = startBriefing;
  useEffect(() => {
    if (!briefingDue) return;
    let gone = false;
    const onGreetingEnd = () => {
      const b = briefRef.current;
      if (!gone && b && !b.played) void startRef.current(b);
      afterGreeting.current = false;
    };
    window.addEventListener(GREETING_ENDED, onGreetingEnd);
    void (async () => {
      const b = await loadBrief();
      if (gone || !b || b.played) return;
      const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
      if (active && !greetingPending()) void startRef.current(b);
    })();
    return () => {
      gone = true;
      window.removeEventListener(GREETING_ENDED, onGreetingEnd);
    };
    // Only on first load of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefingDue]);

  /** The Start button: the same click also starts the greeting if it's due here; the briefing follows it. */
  const onStartClick = (b: Brief) => {
    if (greetingPending()) {
      afterGreeting.current = true;
      setBriefState("loading");
      // In case the greeting can't play at all, don't leave the briefing hanging.
      window.setTimeout(() => {
        if (afterGreeting.current) {
          afterGreeting.current = false;
          void startRef.current(b);
        }
      }, 75_000);
      return;
    }
    void startBriefing(b);
  };

  const listen = useCallback(() => {
    hush();
    stopListening();
    setError(null);
    const r = newRecognition();
    if (!r) {
      setError("This browser can't listen. Use Chrome, Edge or Safari, or type instead.");
      return;
    }
    r.lang = "en-US";
    r.interimResults = true;
    r.continuous = false;
    heard.current = "";
    r.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      heard.current = text;
      setDraft(text);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setError("The browser blocked the microphone. Allow it in the address bar, then try again.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`Couldn't hear (${e.error}).`);
    };
    r.onend = () => {
      recRef.current = null;
      const text = heard.current.trim();
      if (STOP_WORDS.test(text)) {
        // "Stand by" / "That's enough, Jarvis": go quiet, ask nothing.
        setDraft("");
        setMode("idle");
        return;
      }
      if (text) {
        byVoice.current = true;
        void sendRef.current(text);
      } else setMode("idle");
    };
    recRef.current = r;
    setMode("listening");
    try {
      r.start();
    } catch {
      setMode("idle");
    }
  }, [hush, stopListening]);

  const send = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q) return;
      if (GOOD_MORNING.test(q)) {
        setDraft("");
        byVoice.current = false;
        await startBriefing(brief ?? (await loadBrief()));
        return;
      }
      hush();
      stopListening();
      askAbort.current?.abort();
      const ac = new AbortController();
      askAbort.current = ac;
      setDraft("");
      setError(null);
      setMsgs((m) => [...m, { id: `u${Date.now()}`, role: "user", content: q }]);
      setMode("thinking");
      try {
        const r = await fetch("/jarvis/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: q, page: path }), signal: ac.signal });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error ?? "Jarvis couldn't answer.");
        setMsgs((m) => [...m, { id: `a${Date.now()}`, role: "assistant", content: d.text, tools: d.tools }]);
        const again = byVoice.current && canHear;
        byVoice.current = false;
        await talk(d.text, () => (again ? listen() : setMode("idle")));
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
        setError((e as Error).message);
        setMode("idle");
      }
    },
    [brief, canHear, hush, listen, loadBrief, path, startBriefing, stopListening, talk],
  );

  sendRef.current = send;

  /** The big button: open and listen; or cut Jarvis off; or stop listening. */
  const onOrb = () => {
    if (!open) {
      setOpen(true);
      if (canHear && status?.brain !== false) listen();
      return;
    }
    if (mode === "speaking" || mode === "thinking") {
      askAbort.current?.abort();
      if (canHear) listen();
      else {
        hush();
        setMode("idle");
      }
      return;
    }
    if (mode === "listening") {
      stopListening();
      setMode("idle");
      return;
    }
    if (canHear) listen();
  };

  const close = useCallback(() => {
    hush();
    stopListening();
    askAbort.current?.abort();
    setMode("idle");
    setOpen(false);
  }, [hush, stopListening]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !open) return;
      if (mode === "speaking" || mode === "listening") {
        hush();
        stopListening();
        setMode("idle");
      } else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, hush, mode, open, stopListening]);

  useEffect(() => () => {
    hush();
    stopListening();
  }, [hush, stopListening]);

  const clear = async () => {
    hush();
    await fetch("/jarvis/chat", { method: "DELETE" }).catch(() => {});
    setMsgs([]);
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (next) hush();
    try {
      window.localStorage.setItem("jm_jarvis_muted", next ? "1" : "0");
    } catch {}
  };

  const off = status && !status.brain;

  return (
    <>
      {open ? (
        <section className="jarvis-panel" aria-label="Jarvis">
          <header className="jarvis-head">
            <strong>Jarvis</strong>
            <span className={`jarvis-state is-${mode}`}>{off ? "Not switched on yet" : STATUS[mode]}</span>
            <button
              type="button"
              className={`jarvis-x${view === "briefing" ? " is-on" : ""}`}
              onClick={() => {
                const next = view === "briefing" ? "chat" : "briefing";
                setView(next);
                if (next === "briefing" && !brief && briefState !== "loading") void loadBrief();
              }}
              title="Morning briefing"
              aria-label="Morning briefing"
            >
              ☀
            </button>
            <button type="button" className="jarvis-x" onClick={toggleMute} title={muted ? "Turn voice on" : "Mute voice (text only)"} aria-label={muted ? "Turn voice on" : "Mute voice"}>
              {muted ? "🔇" : "🔊"}
            </button>
            <button type="button" className="jarvis-x" onClick={close} aria-label="Close Jarvis">
              ✕
            </button>
          </header>
          <div className="jarvis-list" ref={listRef}>
            {view === "briefing" ? (
              <div className="jarvis-brief">
                <div className="jarvis-brief-bar">
                  <strong>Morning briefing</strong>
                  {briefState === "loading" ? <span>Putting it together…</span> : null}
                  {brief && (briefState === "playing" || briefState === "paused") ? (
                    <>
                      <button type="button" className="btn small" onClick={pauseBriefing}>
                        {briefState === "paused" ? "Resume" : "Pause"}
                      </button>
                      <button type="button" className="btn small" onClick={skipBriefing}>
                        Skip
                      </button>
                    </>
                  ) : brief ? (
                    <button type="button" className="btn small primary" onClick={() => void startBriefing(brief)}>
                      {brief.played || briefState === "done" ? "Replay" : "Play"}
                    </button>
                  ) : null}
                  {brief && briefState !== "playing" && briefState !== "paused" ? (
                    <button type="button" className="btn small" onClick={() => void loadBrief(true)} title="Make a new briefing with the latest information">
                      Refresh
                    </button>
                  ) : null}
                </div>
                {brief?.facts.weather ? <WeatherCard w={brief.facts.weather} concerns={brief.facts.weatherConcerns} /> : brief ? <p className="jarvis-note">The weather service couldn&rsquo;t be reached.</p> : null}
                {brief ? <p className="jarvis-brief-text">{brief.script}</p> : null}
              </div>
            ) : null}
            {view === "chat" && off ? (
              <p className="jarvis-note">
                Jarvis needs an Anthropic API key before he can answer. Add <code>ANTHROPIC_API_KEY</code> in Railway &gt; main &gt; Variables. For his own
                voice, also add <code>ELEVENLABS_API_KEY</code> and <code>ELEVENLABS_VOICE_ID</code>.
              </p>
            ) : null}
            {view === "chat" && !off && !msgs.length ? (
              <p className="jarvis-note">
                Ask about any job, in plain words. For example: &ldquo;What&rsquo;s this job&rsquo;s cost per square foot?&rdquo;, &ldquo;Which bills are waiting on me?&rdquo;, &ldquo;What&rsquo;s
                late on the schedule?&rdquo; or &ldquo;Which subs are missing insurance?&rdquo;
              </p>
            ) : null}
            {view === "chat" && msgs.map((m) => (
              <div key={m.id} className={`jarvis-msg is-${m.role}`}>
                {m.content}
              </div>
            ))}
            {view === "chat" && mode === "thinking" ? <div className="jarvis-msg is-assistant is-wait">…</div> : null}
          </div>
          {error ? <p className="jarvis-error">{error}</p> : null}
          <form
            className="jarvis-form"
            onSubmit={(e) => {
              e.preventDefault();
              byVoice.current = false;
              void send(draft);
            }}
          >
            <input
              value={draft}
              onChange={(e) => {
                if (mode === "speaking") {
                  hush();
                  setMode("idle");
                }
                if (mode === "listening") {
                  stopListening();
                  setMode("idle");
                }
                setDraft(e.target.value);
              }}
              placeholder={mode === "listening" ? "Listening…" : "Ask Jarvis…"}
              aria-label="Ask Jarvis"
              disabled={!!off}
            />
            <button type="submit" className="btn primary" disabled={!!off || !draft.trim() || mode === "thinking"}>
              Ask
            </button>
          </form>
          <footer className="jarvis-foot">
            <span>{status && !status.voice && status.brain ? "Using the browser voice until ElevenLabs is set up." : " "}</span>
            {msgs.length ? (
              <button type="button" className="linklike" onClick={clear}>
                New conversation
              </button>
            ) : null}
          </footer>
        </section>
      ) : null}
      {!open && briefState === "ready" && brief && !brief.played ? (
        <div className="jarvis-start" role="status">
          <button type="button" className="btn primary" onClick={() => onStartClick(brief)}>
            ▶ Start morning briefing
          </button>
          <button type="button" className="jarvis-x" onClick={skipBriefing} aria-label="Skip today's briefing" title="Skip today's briefing">
            ✕
          </button>
        </div>
      ) : null}
      <button
        type="button"
        className={`jarvis-orb is-${open ? mode : briefState === "ready" && brief && !brief.played ? "attention" : "idle"}${muted ? " is-muted" : ""}`}
        onClick={onOrb}
        aria-label={!open ? "Talk to Jarvis" : mode === "speaking" ? "Interrupt Jarvis and talk" : mode === "listening" ? "Stop listening" : "Talk to Jarvis"}
        title="Jarvis"
      >
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
          <path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2Z" />
        </svg>
      </button>
    </>
  );
}
