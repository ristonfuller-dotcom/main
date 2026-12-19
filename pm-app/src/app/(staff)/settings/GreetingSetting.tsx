"use client";

import { useEffect, useState } from "react";
import { GREET_DAY_KEY, GREET_OFF_KEY, alaskaHour, greetingLine } from "@/lib/greeting";
import { playGreeting } from "@/components/MorningGreeting";

/** Settings > Jarvis morning greeting: on/off for this computer or phone, plus a test button. */
export function GreetingSetting({ fullName }: { fullName: string | null }) {
  const [on, setOn] = useState(true);
  const [ready, setReady] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    try {
      setOn(window.localStorage.getItem(GREET_OFF_KEY) !== "1");
    } catch {}
    setReady(true);
  }, []);
  const flip = (next: boolean) => {
    setOn(next);
    try {
      if (next) window.localStorage.removeItem(GREET_OFF_KEY);
      else window.localStorage.setItem(GREET_OFF_KEY, "1");
    } catch {}
  };
  return (
    <div className="card stack" id="greeting">
      <div>
        <h2 style={{ margin: 0 }}>Jarvis morning greeting</h2>
        <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
          The first time you open Job Manager each day, a short sound plays and Jarvis says &ldquo;{greetingLine(fullName, 8)}&rdquo; If sound is blocked, it plays on your first tap or click. This switch is for this computer or phone only.
        </p>
      </div>
      <div className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
        <label style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: "0.5rem", margin: 0, fontWeight: 700 }}>
          <input type="checkbox" checked={on} disabled={!ready} onChange={(e) => flip(e.target.checked)} />
          {on ? "On" : "Off"}
        </label>
        <button type="button" className="btn" onClick={() => void playGreeting(greetingLine(fullName, alaskaHour()))}>
          Play it now
        </button>
        <button
          type="button"
          className="btn"
          title="Plays again the next time you open Job Manager today"
          onClick={() => {
            try {
              window.localStorage.removeItem(GREET_DAY_KEY);
            } catch {}
            setArmed(true);
          }}
        >
          Play on next open
        </button>
      </div>
      {armed ? (
        <p className="success" style={{ margin: 0 }}>
          Ready. Close this tab, then open Job Manager in a new tab. It plays once (tap the page if your browser holds the sound).
        </p>
      ) : null}
    </div>
  );
}
