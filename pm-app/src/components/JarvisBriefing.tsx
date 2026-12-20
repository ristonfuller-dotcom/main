"use client";

// Jarvis's morning briefing (owner only). On the first open of a workday morning it follows
// the "Good morning" greeting, in the Jarvis voice (ElevenLabs). If the browser holds sound
// back, a "Start morning briefing" button waits instead. Plays once a day across devices.
// Muted (the Ask Jarvis mute on Today) or no voice set up: the briefing shows as text only;
// Job Manager never reads it in a computer voice.
// Anywhere in the app, the event OPEN_BRIEFING opens the panel again (Today has a button).

import { useCallback, useEffect, useRef, useState } from "react";
import { GREETING_ENDED, greetingPending } from "./MorningGreeting";
import { WeatherCard } from "./WeatherCard";
import type { BriefingFacts } from "@/lib/jarvis/briefing-text";

type Brief = { day: string; script: string; facts: BriefingFacts; played: boolean; due: boolean; voice: boolean };
type State = "none" | "loading" | "ready" | "fetching-voice" | "playing" | "paused" | "done";

export const OPEN_BRIEFING = "jm:open-briefing";
const MUTE_KEY = "jm_jarvis_mute";

const muted = () => {
  try {
    return window.localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
};

const tell = (skipped: boolean) =>
  fetch("/jarvis/briefing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skipped }) }).catch(() => {});

export function JarvisBriefing({ due }: { due: boolean }) {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [state, setState] = useState<State>("none");
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  const load = useCallback(async (fresh = false): Promise<Brief | null> => {
    setState("loading");
    setNote(null);
    try {
      const r = await fetch(`/jarvis/briefing${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "The briefing isn't available.");
      if (fresh && urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
      setBrief(d);
      setState("ready");
      return d as Brief;
    } catch (e) {
      setNote((e as Error).message);
      setState("none");
      return null;
    }
  }, []);

  const stop = useCallback(() => {
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
  }, []);

  /** Play it: Jarvis's voice when it's set up and not muted, otherwise the text alone. */
  const play = useCallback(
    async (b: Brief | null) => {
      if (!b) return;
      setOpen(true);
      setNote(null);
      if (!b.played) {
        void tell(false);
        setBrief({ ...b, played: true });
      }
      if (!b.voice || muted()) {
        setNote(!b.voice ? "Jarvis's voice isn't set up yet, so here it is on screen." : "Jarvis is muted, so here it is on screen.");
        setState("done");
        return;
      }
      try {
        if (!urlRef.current) {
          setState("fetching-voice");
          const r = await fetch("/jarvis/briefing/audio", { cache: "no-store" });
          if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Jarvis's voice didn't come through.");
          urlRef.current = URL.createObjectURL(await r.blob());
        }
        const a = audioRef.current ?? new Audio();
        audioRef.current = a;
        a.src = urlRef.current;
        a.onended = () => setState("done");
        a.currentTime = 0;
        setState("playing");
        await a.play();
      } catch (e) {
        const blocked = (e as Error)?.name === "NotAllowedError";
        setNote(blocked ? "Your browser held the sound back. Press Play." : (e as Error).message);
        setState(blocked ? "ready" : "done");
      }
    },
    [],
  );

  const pause = () => {
    const a = audioRef.current;
    if (!a) return;
    if (state === "playing") {
      a.pause();
      setState("paused");
    } else if (state === "paused") {
      void a.play().catch(() => {});
      setState("playing");
    }
  };

  const skip = () => {
    stop();
    setState("done");
    setOpen(false);
    void tell(true);
    if (brief) setBrief({ ...brief, played: true });
  };

  const close = () => {
    stop();
    if (state === "playing" || state === "paused") setState("done");
    setOpen(false);
  };

  // First open of a workday morning: get it ready, then play after the greeting (when one is
  // coming on this device), or straight away if the browser already allows sound.
  const playRef = useRef(play);
  playRef.current = play;
  const briefRef = useRef<Brief | null>(null);
  briefRef.current = brief;
  const waiting = useRef(false);
  useEffect(() => {
    if (!due) return;
    let gone = false;
    const onGreetingEnd = () => {
      waiting.current = false;
      const b = briefRef.current;
      if (!gone && b && !b.played) void playRef.current(b);
    };
    window.addEventListener(GREETING_ENDED, onGreetingEnd);
    void (async () => {
      const b = await load();
      if (gone || !b || b.played) return;
      const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
      if (active && !greetingPending()) void playRef.current(b);
    })();
    return () => {
      gone = true;
      window.removeEventListener(GREETING_ENDED, onGreetingEnd);
    };
  }, [due, load]);

  // "Morning briefing" button on Today, any time of day.
  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      if (!briefRef.current) void load();
    };
    window.addEventListener(OPEN_BRIEFING, onOpen);
    return () => window.removeEventListener(OPEN_BRIEFING, onOpen);
  }, [load]);

  useEffect(
    () => () => {
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  /** The Start button. The same click also starts the greeting if it's due here; the briefing follows it. */
  const onStart = (b: Brief) => {
    if (greetingPending()) {
      waiting.current = true;
      setState("loading");
      // If the greeting can't play at all, don't leave the briefing hanging.
      window.setTimeout(() => {
        if (waiting.current) {
          waiting.current = false;
          void playRef.current(b);
        }
      }, 75_000);
      return;
    }
    void play(b);
  };

  const showStart = !open && state === "ready" && brief && !brief.played;

  return (
    <>
      {showStart && brief ? (
        <div className="jarvis-start" role="status" data-jarvis-ignore>
          <button type="button" className="btn primary" onClick={() => onStart(brief)}>
            ▶ Start morning briefing
          </button>
          <button type="button" className="jarvis-x" onClick={skip} aria-label="Skip today's briefing" title="Skip today's briefing">
            ✕
          </button>
        </div>
      ) : null}
      {open ? (
        <section className="jarvis-brief-panel" aria-label="Morning briefing" data-jarvis-ignore>
          <div className="jarvis-brief-bar">
            <strong>Morning briefing</strong>
            {state === "loading" ? <span>Putting it together…</span> : null}
            {state === "fetching-voice" ? <span>Warming up the voice…</span> : null}
            {state === "playing" || state === "paused" ? (
              <>
                <button type="button" className="btn small" onClick={pause}>
                  {state === "paused" ? "Resume" : "Pause"}
                </button>
                <button type="button" className="btn small" onClick={skip}>
                  Skip
                </button>
              </>
            ) : brief && (state === "ready" || state === "done") ? (
              <>
                <button type="button" className="btn small primary" onClick={() => void play(brief)}>
                  {brief.played ? "Replay" : "Play"}
                </button>
                <button type="button" className="btn small" onClick={() => void load(true)} title="Make a new briefing with the latest information">
                  Refresh
                </button>
              </>
            ) : null}
            <button type="button" className="jarvis-x" onClick={close} aria-label="Close the briefing" title="Close">
              ✕
            </button>
          </div>
          {note ? <p className="jarvis-note">{note}</p> : null}
          {brief?.facts.weather ? (
            <WeatherCard w={brief.facts.weather} concerns={brief.facts.weatherConcerns} />
          ) : brief ? (
            <p className="jarvis-note">The weather service couldn&rsquo;t be reached.</p>
          ) : null}
          {brief ? <p className="jarvis-brief-text">{brief.script}</p> : null}
        </section>
      ) : null}
    </>
  );
}

/** Today page button that opens the briefing panel. */
export function OpenBriefingButton() {
  return (
    <button type="button" className="btn small" onClick={() => window.dispatchEvent(new Event(OPEN_BRIEFING))}>
      ☀ Morning briefing
    </button>
  );
}
