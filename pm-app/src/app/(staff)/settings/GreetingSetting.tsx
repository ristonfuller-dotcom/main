"use client";

import { useEffect, useState } from "react";
import { GREET_DAY_KEY, GREET_OFF_KEY, GREET_SOUNDS, GREET_SOUND_KEY, type GreetSound, greetingLine } from "@/lib/greeting";
import { playGreeting, savedSound, stopGreeting } from "@/components/MorningGreeting";
import { removeGreetingAudio, uploadGreetingAudio } from "./actions";

type GreetFile = { id: string; file_name: string } | null;

/** Settings > Jarvis greeting: on/off and sound for this device, your own music and voice files, test buttons. */
export function GreetingSetting({ fullName, music, voice, night: nightFile }: { fullName: string | null; music: GreetFile; voice: GreetFile; night: GreetFile }) {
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
  const url = (f: GreetFile) => (f ? `/files/${f.id}` : null);
  const row = { display: "flex", flexDirection: "row", alignItems: "center", gap: "0.5rem", margin: 0, fontWeight: 700 } as const;
  const opening = music ? "your opening music" : "a sound";
  const says = voice ? "your recorded Jarvis voice plays." : <>Jarvis says &ldquo;{morning}&rdquo;</>;

  return (
    // data-jarvis-ignore: clicks in here never start the automatic morning greeting.
    <div className="card stack" id="greeting" data-jarvis-ignore>
      <div>
        <h2 style={{ margin: 0 }}>Jarvis greeting</h2>
        <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
          Mornings (4 AM to noon, Alaska time), the first time you open Job Manager, {opening} plays, then {says} If your browser holds the
          sound back, it plays on your first click on the page. At your evening shutdown, press <strong>Good night</strong> on the Today page
          and {nightFile ? "your recorded good night plays." : <>Jarvis says &ldquo;{night}&rdquo;</>} Upload your recordings below so every
          line is in your Jarvis voice; anything without a recording uses the computer voice. On/off and the sound are set separately on each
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
          <select value={sound} disabled={!ready || !!music} onChange={(e) => pick(e.target.value as GreetSound)}>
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
            void playGreeting({ line: morning, sound, audioUrl: url(music), voiceUrl: url(voice) }, { onEnd: () => setPlaying(false) });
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

      <GreetingFileSlot
        kind="greeting_audio"
        title="Opening music"
        file={music}
        using="Plays first each morning (first 45 seconds: 20 loud, then a slow 25-second fade)"
        removeLabel="Remove, use the built-in sound"
        help="Upload an MP3, WAV or M4A file (up to 15 MB). It plays first, in place of the built-in sound: just the first 45 seconds, full volume for 20 seconds, then a slow fade over 25. Jarvis comes in 5 seconds into the fade and the music drops to a quarter volume under the voice."
      />
      <GreetingFileSlot
        kind="greeting_voice"
        title="Jarvis's morning voice"
        file={voice}
        using="Plays after the opening music, in place of the computer voice"
        removeLabel="Remove, use the computer voice"
        help={`Upload a recording (MP3, WAV or M4A, up to 15 MB). It plays after the opening music, in place of the computer voice saying "${morning}"`}
      />
      <GreetingFileSlot
        kind="greeting_night"
        title="Jarvis's good night voice"
        file={nightFile}
        using="Plays when you press Good night, in place of the computer voice"
        removeLabel="Remove, use the computer voice"
        help={`Upload a recording (MP3, WAV or M4A, up to 15 MB). It plays when you press Good night on the Today page, in place of the computer voice saying "${night}"`}
      />
      <p className="small muted" style={{ margin: 0 }}>
        Only upload audio you have the right to use. Your files stay in Job Manager&apos;s own storage.
      </p>
    </div>
  );
}

function GreetingFileSlot({
  kind,
  title,
  file,
  using,
  removeLabel,
  help,
}: {
  kind: "greeting_audio" | "greeting_voice" | "greeting_night";
  title: string;
  file: GreetFile;
  using: string;
  removeLabel: string;
  help: string;
}) {
  return (
    <div className="stack" style={{ borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
      <strong>{title}</strong>
      {file ? (
        <form action={removeGreetingAudio} className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <input type="hidden" name="kind" value={kind} />
          <span className="small">
            {using}: <strong>{file.file_name}</strong>
          </span>
          <button className="btn danger small">{removeLabel}</button>
        </form>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          {help}
        </p>
      )}
      <form action={uploadGreetingAudio} className="row" style={{ alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
        <input type="hidden" name="kind" value={kind} />
        <input type="file" name="audio" accept="audio/*,.mp3,.wav,.m4a,.ogg" required aria-label={`${title} file`} />
        <button className="btn primary">{file ? "Replace file" : "Upload"}</button>
      </form>
    </div>
  );
}
