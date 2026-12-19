"use client";

import { useEffect, useState } from "react";
import {
  GREET_DAY_KEY,
  GREET_OFF_KEY,
  GREET_SOUNDS,
  GREET_SOUND_KEY,
  type GreetCounts,
  type GreetSound,
  alaskaHour,
  greetingScript,
} from "@/lib/greeting";
import { playGreeting, savedSound } from "@/components/MorningGreeting";
import { removeGreetingAudio, uploadGreetingAudio } from "./actions";

/** Settings > Jarvis morning greeting: on/off and sound for this device, your own audio file, test buttons. */
export function GreetingSetting({
  fullName,
  counts,
  audio,
}: {
  fullName: string | null;
  counts: GreetCounts;
  audio: { id: string; file_name: string } | null;
}) {
  const [on, setOn] = useState(true);
  const [sound, setSound] = useState<GreetSound>("deep-space");
  const [ready, setReady] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    try {
      setOn(window.localStorage.getItem(GREET_OFF_KEY) !== "1");
    } catch {}
    setSound(savedSound());
    setReady(true);
  }, []);
  const flip = (next: boolean) => {
    setOn(next);
    try {
      if (next) window.localStorage.removeItem(GREET_OFF_KEY);
      else window.localStorage.setItem(GREET_OFF_KEY, "1");
    } catch {}
  };
  const pick = (id: GreetSound) => {
    setSound(id);
    try {
      window.localStorage.setItem(GREET_SOUND_KEY, id);
    } catch {}
  };
  const lines = greetingScript(fullName, alaskaHour(), counts);
  const audioUrl = audio ? `/files/${audio.id}` : null;
  const row = { display: "flex", flexDirection: "row", alignItems: "center", gap: "0.5rem", margin: 0, fontWeight: 700 } as const;

  return (
    <div className="card stack" id="greeting">
      <div>
        <h2 style={{ margin: 0 }}>Jarvis morning greeting</h2>
        <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
          The first time you open Job Manager each day, a sound plays. When it finishes, Jarvis says: &ldquo;{lines.join(" ")}&rdquo; If your
          browser holds the sound back, it plays on your first tap or click. On/off and the sound are set separately on each computer or phone.
        </p>
      </div>
      <div className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
        <label style={row}>
          <input type="checkbox" checked={on} disabled={!ready} onChange={(e) => flip(e.target.checked)} />
          {on ? "On" : "Off"}
        </label>
        <label style={row}>
          Sound
          <select value={sound} disabled={!ready || !!audio} onChange={(e) => pick(e.target.value as GreetSound)}>
            {GREET_SOUNDS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" onClick={() => void playGreeting(lines, sound, undefined, audioUrl)}>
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

      <div className="stack" style={{ borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
        <strong>Use my own greeting audio</strong>
        {audio ? (
          <form action={removeGreetingAudio} className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <span className="small">
              Playing your file instead of the built-in sound and voice: <strong>{audio.file_name}</strong>
            </span>
            <button className="btn danger small">Remove, use the built-in greeting</button>
          </form>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            Upload an MP3, WAV or M4A file (up to 15 MB). It plays at full volume in place of the built-in sound and voice. Only upload audio you have the right to use.
          </p>
        )}
        <form action={uploadGreetingAudio} className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <input type="file" name="audio" accept="audio/*,.mp3,.wav,.m4a,.ogg" required />
          <button className="btn primary">{audio ? "Replace file" : "Upload"}</button>
        </form>
      </div>
    </div>
  );
}
