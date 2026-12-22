"use client";

// Jarvis's morning briefing (owner only). On the first open of a workday morning it follows
// the "Good morning" greeting, in the Jarvis voice (ElevenLabs). If the browser holds sound
// back, a "Start morning briefing" button waits instead. Plays once a day across devices.
// Muted (the Ask Jarvis mute on Today) or no voice set up: the briefing shows as text only;
// Job Manager never reads it in a computer voice.
// Anywhere in the app, the event OPEN_BRIEFING opens the panel again (Today has a button).

import { stopCarried } from "./jarvis-carry";
import { useCallback, useEffect, useRef, useState } from "react";
import { floorTaken, takeFloor } from "./jarvis-floor";
import { GREETING_ENDED, greetingPending, START_GREETING } from "./MorningGreeting";
import { JarvisStage, type StagePanel } from "./JarvisStage";
import type { BriefingFacts } from "@/lib/jarvis/briefing-text";

type Brief = {
  day: string;
  script: string;
  facts: BriefingFacts;
  played: boolean;
  due: boolean;
  voice: boolean;
};
type State =
  | "none"
  | "loading"
  | "ready"
  | "fetching-voice"
  | "playing"
  | "paused"
  | "done";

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
  fetch("/jarvis/briefing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ skipped }),
  }).catch(() => {});

export function JarvisBriefing({ due }: { due: boolean }) {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [state, setState] = useState<State>("none");
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [voice, setVoice] = useState<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const release = useRef<() => void>(() => {});

  /** Take the floor. If another voice takes it later, this one pauses and can be resumed. */
  const speakNow = useCallback(() => {
    let on = true;
    const free = takeFloor(() => {
      on = false;
      const a = audioRef.current;
      const midway = Boolean(a && !a.paused && !a.ended);
      a?.pause();
      setState((s) => (s === "playing" ? (midway ? "paused" : "done") : s === "fetching-voice" ? "ready" : s));
    });
    release.current = () => {
      on = false;
      free();
    };
    return () => on;
  }, []);

  const load = useCallback(async (fresh = false): Promise<Brief | null> => {
    setState("loading");
    setNote(null);
    try {
      const r = await fetch(`/jarvis/briefing${fresh ? "?fresh=1" : ""}`, {
        cache: "no-store",
      });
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
    release.current();
  }, []);

  /** Play it: Jarvis's voice when it's set up and not muted, otherwise the text alone. */
  const play = useCallback(async (b: Brief | null) => {
    if (!b) return;
    setOpen(true);
    setNote(null);
    if (!b.played) {
      void tell(false);
      setBrief({ ...b, played: true });
    }
    if (!b.voice || muted()) {
      setNote(
        !b.voice
          ? "Jarvis's voice isn't set up yet, so here it is on screen."
          : "Jarvis is muted, so here it is on screen.",
      );
      setState("done");
      return;
    }
    // From here on nothing else starts by itself, even while the voice is still being made.
    const stillMine = speakNow();
    try {
      if (!urlRef.current) {
        setState("fetching-voice");
        const r = await fetch("/jarvis/briefing/audio", { cache: "no-store" });
        if (!r.ok)
          throw new Error(
            ((await r.json().catch(() => ({}))) as { error?: string }).error ??
              "Jarvis's voice didn't come through.",
          );
        urlRef.current = URL.createObjectURL(await r.blob());
      }
      if (!stillMine()) return; // another voice, or Close, came first
      stopCarried();
      const a = audioRef.current ?? new Audio();
      audioRef.current = a;
      setVoice(a);
      a.src = urlRef.current;
      a.onended = () => {
        release.current();
        setState("done");
      };
      a.currentTime = 0;
      setState("playing");
      await a.play();
    } catch (e) {
      if (!stillMine()) return; // stopped by another voice, not a failure
      release.current();
      const blocked = (e as Error)?.name === "NotAllowedError";
      setNote(
        blocked
          ? "Your browser held the sound back. Press Play."
          : (e as Error).message,
      );
      setState(blocked ? "ready" : "done");
    }
  }, [speakNow]);

  const pause = () => {
    const a = audioRef.current;
    if (!a) return;
    if (state === "playing") {
      a.pause();
      release.current();
      setState("paused");
    } else if (state === "paused") {
      speakNow();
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
    if (state === "playing" || state === "paused" || state === "fetching-voice") setState("done");
    setOpen(false);
  };

  // First open of a workday morning: get it ready, then play after the greeting (when one is
  // coming on this device), or straight away if the browser already allows sound.
  const playRef = useRef(play);
  playRef.current = play;
  const briefRef = useRef<Brief | null>(null);
  briefRef.current = brief;
  useEffect(() => {
    if (!due) return;
    let gone = false;
    const onGreetingEnd = () => {
      const b = briefRef.current;
      // Something else took over from the greeting: the Start button is there for later.
      if (gone || !b || b.played) return;
      if (floorTaken()) setState((s) => (s === "loading" ? "ready" : s));
      else void playRef.current(b);
    };
    window.addEventListener(GREETING_ENDED, onGreetingEnd);
    void (async () => {
      const b = await load();
      if (gone || !b || b.played) return;
      const active = (
        navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }
      ).userActivation?.hasBeenActive;
      // Not while the greeting is still to come or still playing: its end starts the briefing.
      if (active && !greetingPending() && !floorTaken()) void playRef.current(b);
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
      release.current();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  /** The Start button. The same click also starts the greeting if it's due here; the briefing follows it. */
  const onStart = (b: Brief) => {
    if (greetingPending() && !floorTaken()) {
      window.dispatchEvent(new Event(START_GREETING));
      // The greeting is on; the briefing follows when it ends.
      if (floorTaken()) return setState("loading");
    }
    void play(b);
  };

  const showStart = !open && state === "ready" && brief && !brief.played;

  const panels = brief ? briefingPanels(brief.facts) : [];
  const orb =
    state === "playing"
      ? "speaking"
      : state === "loading" || state === "fetching-voice"
        ? "thinking"
        : "idle";
  const playing = state === "playing" || state === "paused";

  return (
    <>
      {showStart && brief ? (
        <div className="jarvis-start" role="status" data-jarvis-ignore>
          <button
            type="button"
            className="jv-sq is-gold"
            onClick={() => onStart(brief)}
          >
            Start morning briefing
          </button>
          <button
            type="button"
            className="jarvis-x"
            onClick={skip}
            aria-label="Skip today's briefing"
            title="Skip today's briefing"
          >
            ✕
          </button>
        </div>
      ) : null}
      {open ? (
        <JarvisStage
          title="Morning briefing"
          script={
            brief?.script ??
            (state === "loading" ? "Putting it together, sir." : "")
          }
          panels={panels}
          audio={voice}
          orb={orb}
          onClose={close}
          note={note}
          controls={
            playing ? (
              <>
                <button type="button" className="jv-sq" onClick={pause}>
                  {state === "paused" ? "Resume" : "Pause"}
                </button>
                <button type="button" className="jv-sq" onClick={skip}>
                  Skip
                </button>
              </>
            ) : brief && (state === "ready" || state === "done") ? (
              <>
                <button
                  type="button"
                  className="jv-sq is-gold"
                  onClick={() => void play(brief)}
                >
                  {brief.played ? "Replay" : "Play"}
                </button>
                <button
                  type="button"
                  className="jv-sq"
                  onClick={() => void load(true)}
                  title="Make a new briefing with the latest information"
                >
                  Refresh
                </button>
              </>
            ) : null
          }
        />
      ) : null}
    </>
  );
}

const deg = (n: number | null | undefined) => (n == null ? "–" : `${n}°`);
const akTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString("en-US", {
        timeZone: "America/Anchorage",
        hour: "numeric",
        minute: "2-digit",
      })
    : "–";

/** What lights up on screen as Jarvis gets to each part of the briefing. */
export function briefingPanels(f: BriefingFacts): StagePanel[] {
  const out: StagePanel[] = [];
  const w = f.weather;
  if (w) {
    out.push({
      key: "weather",
      label: w.place.toUpperCase(),
      value: `${deg(w.now.tempF)}${w.now.gustMph || w.next24.gustMaxMph ? ` · gusts ${w.now.gustMph ?? w.next24.gustMaxMph}` : ""}`,
      sub: `Feels ${deg(w.now.feelsLikeF)}. High ${deg(w.today?.high)}, low ${deg(w.next24.lowF)}. Sun ${akTime(w.sun.sunrise)} to ${akTime(w.sun.sunset)}.${w.alerts[0] ? ` ${w.alerts[0].event}.` : ""}`,
      tone: "cold",
      match:
        /degree|weather|wind|gust|snow|feel|temperature|cold|warm|daylight|sun/i,
    });
  }
  // The weather alert already shows with the weather.
  const concerns = f.weatherConcerns.filter(
    (c) => !c.text.startsWith("National Weather Service"),
  );
  if (concerns.length) {
    out.push({
      key: "watch",
      label: "WATCH OUT",
      value: concerns[0].text.replace(/\.$/, ""),
      sub: concerns
        .slice(1, 3)
        .map((c) => c.text)
        .join(" "),
      tone: concerns.some((c) => c.level === "warning") ? "warn" : "plain",
      match:
        /crane|pour|concrete|lift|ice|icy|plow|careful|watch|hold off|advisory|warning|roof|sheets/i,
    });
  }
  const late = f.deadlines.filter((d) => d.late);
  if (f.deadlines.length || f.jobFinishes.length) {
    const d = late[0] ?? f.deadlines[0];
    out.push({
      key: "deadlines",
      label: "DEADLINES",
      value: d
        ? `${d.job} · ${d.task}${d.late ? " (late)" : ""}`
        : `${f.jobFinishes[0].job} finishes ${f.jobFinishes[0].finish}`,
      sub:
        late.length > 1
          ? `${late.length} things past due.`
          : f.deadlines.length > 1
            ? `${f.deadlines.length} coming up this week.`
            : undefined,
      tone: late.length ? "warn" : "plain",
      match: /late|due|deadline|behind|finish|schedule|starts|start/i,
    });
  }
  if (f.waiting.length) {
    const x = f.waiting.find((i) => i.late || i.dueToday) ?? f.waiting[0];
    out.push({
      key: "waiting",
      label: "WAITING ON",
      value: `${x.title}${x.late ? " · late" : x.dueToday ? " · due today" : ""}`,
      sub:
        [
          x.owner ? `Owner: ${x.owner}.` : "",
          f.waiting.length > 1 ? `${f.waiting.length} open.` : "",
        ]
          .filter(Boolean)
          .join(" ") || undefined,
      tone: x.late ? "warn" : "plain",
      match: /waiting|owe|hasn|has not|still|chase|back from|answer/i,
    });
  }
  if (f.todayList.length || f.counts.billsToApprove || f.counts.bidsIn) {
    const bits = [
      f.todayList[0]?.title,
      f.counts.billsToApprove
        ? `${f.counts.billsToApprove} bills to approve`
        : "",
      f.counts.bidsIn ? `${f.counts.bidsIn} bids in` : "",
    ].filter(Boolean);
    out.push({
      key: "priorities",
      label: "PRIORITIES",
      value: bits.slice(0, 2).join(" · "),
      sub:
        f.todayList.length > 1
          ? `${f.todayList.length} on your list today.`
          : undefined,
      tone: "gold",
      match:
        /suggest|priorit|first|recommend|list|bills|bids|shall|begin|started/i,
    });
  }
  return out;
}
