"use client";

import { useEffect, useState } from "react";
import { GREET_DAY_KEY, GREET_OFF_KEY, GREET_SOUNDS, GREET_SOUND_KEY, type GreetSound, greetingLine } from "@/lib/greeting";
import { playGreeting, savedSound, stopGreeting } from "@/components/MorningGreeting";
import { removeGreetingAudio, uploadGreetingAudio } from "./actions";

/** Settings > Jarvis greeting: on/off and sound for this device, your own audio file, test buttons. */
export function GreetingSetting({ fullName, audio }: { fullName: string | null; audio: { id: string; file_name: string } | null }) {
  const [on, setOn] = useState(true);
  const [sound, setSound] = useState<GreetSound>("deep-space");
  const [ready, setReady] = useState(false);
  const [armed, setArmed] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    try {
      setOn(window.localStorage.getItem(GREET_OFF_KEY) !== "1");
    } catch {}
    setSound(savedSound());
    setReady(true);
  }, []);
  const flip = (next: boolean) => {
    setOn(next);
    if (!next) {
      stopGreeting();
      setArmed(false);
    }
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
  const morning = greetingLine(fullName, "morning");
  const night = greetingLine(fullName, "night");
  const audioUrl = audio ? `/files/${audio.id}` : null;
  const row = { display: "flex", flexDirection: "row", alignItems: "center", gap: "0.5rem", margin: 0, fontWeight: 700 } as const;

  return (
    // data-jarvis-ignore: clicks in here never start the automatic morning greeting.
    <div className="card stack" id="greeting" data-jarvis-ignore>
      <div>
        <h2 style={{ margin: 0 }}>Jarvis greeting</h2>
        <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
          Mornings (4 AM to noon, Alaska time), the first time you open Job Manager, {audio ? "your audio file" : "a sound"} plays, then Jarvis
          says &ldquo;{morning}&rdquo; If your browser holds the sound back, it plays on your first click on the page. At your evening shutdown,
          press <strong>Good night</strong> on the Today page and Jarvis says &ldquo;{night}&rdquo; On/off and the sound are set separately on each
          computer or phone.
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
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (playing) return stopGreeting();
            setPlaying(true);
            void playGreeting({ line: morning, sound, audioUrl }, { onEnd: () => setPlaying(false) });
          }}
        >
          {playing ? "Stop" : "Play it now"}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!on}
          title={on ? "Plays again the next time you open Job Manager this morning" : "Turn the greeting on first"}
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
          Ready. Close this tab, then open Job Manager in a new tab before noon. It plays once (click the page if your browser holds the sound).
        </p>
      ) : null}

      <div className="stack" style={{ borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
        <strong>Use my own greeting audio</strong>
        {audio ? (
          <form action={removeGreetingAudio} className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <span className="small">
              Plays first each morning, then Jarvis says good morning: <strong>{audio.file_name}</strong>
            </span>
            <button className="btn danger small">Remove, use the built-in sound</button>
          </form>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            Upload an MP3, WAV or M4A file (up to 15 MB). It plays at full volume in place of the built-in sound, then Jarvis says good morning.
            A short clip works best: Jarvis waits for it to finish. Only upload audio you have the right to use.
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
