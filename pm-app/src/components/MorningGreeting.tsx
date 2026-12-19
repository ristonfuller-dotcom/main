"use client";

import { useEffect, useState } from "react";
import { playAwakening } from "./awakening";
import { GREET_DAY_KEY, GREET_OFF_KEY, alaskaDay, alaskaHour, greetingLine } from "@/lib/greeting";

/*
 * Jarvis: the first time the owner opens Job Manager each day (Alaska time), play a short
 * original "arrival" sound made right here in the browser (no recording, no movie clip),
 * then say "Good morning, Mr. Fuller" in the browser's own voice.
 * Browsers don't let a page make sound until you tap or click it once, so if sound is still
 * blocked the greeting waits for the first tap or key press, then plays.
 */

type Ctx = AudioContext;

function newContext(): Ctx | null {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return AC ? new AC() : null;
}

/** A calm English voice if the computer has one; otherwise the browser's default. */
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const en = voices.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  const want = [/UK English Male/i, /Daniel/i, /Ryan/i, /George/i, /Arthur/i, /Thomas/i, /Oliver/i, /Brian/i, /Guy/i, /David/i, /Mark/i];
  for (const re of want) {
    const v = en.find((x) => re.test(x.name));
    if (v) return v;
  }
  return en.find((v) => v.lang.toLowerCase() === "en-gb") ?? en[0] ?? null;
}

export function say(text: string) {
  const s = window.speechSynthesis;
  if (!s) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) u.voice = v;
  u.lang = v?.lang ?? "en-GB";
  u.volume = 1; // loudest the browser voice allows
  u.rate = 0.92;
  u.pitch = 0.9;
  s.cancel();
  s.speak(u);
}

/** Play the whole greeting. Call it from a tap, or once the browser already allows sound. */
export async function playGreeting(line: string, ctx: Ctx | null = newContext()) {
  // Some phones only allow speech that starts during the tap itself, so start a silent line now.
  try {
    const s = window.speechSynthesis;
    if (s) {
      const warm = new SpeechSynthesisUtterance(" ");
      warm.volume = 0;
      s.speak(warm);
      s.getVoices();
    }
  } catch {}
  let wait = 0.3;
  if (ctx) {
    try {
      if (ctx.state !== "running") await ctx.resume();
      wait = playAwakening(ctx);
      window.setTimeout(() => ctx.close().catch(() => {}), 14000);
    } catch {}
  }
  window.setTimeout(() => say(line), wait * 1000);
}

/** Mounted in the staff layout for owners only. */
export function MorningGreeting({ fullName }: { fullName: string | null }) {
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
    let store: Storage;
    try {
      store = window.localStorage;
      if (store.getItem(GREET_OFF_KEY) === "1") return;
      if (store.getItem(GREET_DAY_KEY) === alaskaDay()) return;
    } catch {
      return;
    }
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      cleanup();
      const line = greetingLine(fullName, alaskaHour());
      try {
        store.setItem(GREET_DAY_KEY, alaskaDay());
      } catch {}
      setShown(line);
      window.setTimeout(() => setShown(null), 7000);
      void playGreeting(line, ctx);
    };
    const events = ["pointerdown", "keydown", "touchend"] as const;
    const cleanup = () => events.forEach((e) => window.removeEventListener(e, go, true));
    const ctx = newContext();
    const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
    if (ctx && ctx.state === "running" && active) {
      go(); // this browser already allows sound here
    } else {
      events.forEach((e) => window.addEventListener(e, go, true)); // wait for the first tap or key press
    }
    // Some browsers fill the voice list late.
    window.speechSynthesis?.getVoices();
    return cleanup;
  }, [fullName]);

  if (!shown) return null;
  return (
    <div className="jarvis-hello" role="status" aria-live="polite">
      <span className="jarvis-name">Jarvis</span> {shown}
    </div>
  );
}
