"use client";

import Link from "next/link";
import { Pop } from "./Pop";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { saveVoiceLog } from "@/app/(staff)/projects/field-actions";
import { date, todayLocal } from "@/lib/format";
import { crossTabSpeaking } from "@/lib/jarvis/wake";
import { BEAT_GONE_MS, clock, cutOff, MAX_LOG_SECONDS, retryIn, type LogDraft, type Take, type WrittenUp } from "@/lib/voice-log";
import { JarvisOrb } from "./JarvisOrb";
import { takeFloor } from "./jarvis-floor";
import { cue } from "./jarvis-sound";
import { takeStore, type TakeStore } from "./voice-log-store";

/*
 * Daily log by voice (owner only, on a job's Daily logs page). Tap Talk, say what happened,
 * tap Done. Jarvis writes it up, he fixes it and saves it. The recording stays on the phone
 * (voice-log-store.ts) until the log is saved, so losing signal at any point loses nothing:
 * it's written up when the signal is back, and saving twice can't add it twice.
 */

export type LogOnDay = { log_date: string; work_done: string | null; issues: string | null };

const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
const pickMime = () => (typeof MediaRecorder === "undefined" ? "" : (MIMES.find((t) => MediaRecorder.isTypeSupported(t)) ?? ""));
/** Plenty for speech, and small enough to send on one bar. */
const BITS = 32_000;
const SEND_TIMEOUT_MS = 120_000;

type Live = { take: Take; rec: MediaRecorder; mic: MediaStream; stop: () => void };

/** One tab at a time works on a recording; a browser without locks just goes ahead. */
async function alone<T>(id: string, fn: () => Promise<T>, other: T): Promise<T> {
  if (!navigator.locks) return fn();
  return navigator.locks.request(`jm-voice-log-${id}`, { ifAvailable: true }, async (lock) => (lock ? fn() : other));
}

export function VoiceLog({ ownerId, projectId, job, logs, ready }: { ownerId: string; projectId: string; job: string; logs: LogOnDay[]; ready: boolean }) {
  const router = useRouter();
  const [takes, setTakes] = useState<Take[]>([]);
  const [busy, setBusy] = useState<string | null>(null); // being written up now
  const [noSignal, setNoSignal] = useState(false);
  const [recording, setRecording] = useState<"off" | "asking" | "on">("off");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState(true);
  const store = useRef<TakeStore | null>(null);
  const live = useRef<Live | null>(null);
  const starting = useRef(false);
  const mounted = useRef(false);
  const tries = useRef(0);
  const retry = useRef<number | null>(null);
  const working = useRef(false);

  const refresh = useCallback(async () => {
    const s = (store.current ??= await takeStore());
    const all = await s.all(ownerId).catch(() => []);
    // One cut off by a closed page or a dead battery: what was kept is ready to write up.
    for (const t of all) {
      if (t.id === live.current?.take.id || !cutOff(t, Date.now())) continue;
      t.state = "waiting";
      await s.put(t).catch(() => {});
    }
    if (mounted.current) {
      setKept(s.kept);
      setTakes(all);
    }
    return all;
  }, [ownerId]);

  /** Send one recording to be written up. "later" = no answer: try again when there's signal. */
  const writeUp = useCallback(async (s: TakeStore, id: string): Promise<"done" | "later"> => {
    const t = await s.get(id);
    if (!t || t.state !== "waiting") return "done";
    const fd = new FormData();
    fd.append("audio", await s.sound(t));
    fd.append("project_id", t.projectId);
    fd.append("day", t.day);
    fd.append("seconds", String(t.seconds));
    const ctl = new AbortController();
    const timeout = window.setTimeout(() => ctl.abort(), SEND_TIMEOUT_MS);
    let res: Response;
    let body: (Partial<WrittenUp> & { error?: string }) | null;
    try {
      res = await fetch("/jarvis/log", { method: "POST", body: fd, signal: ctl.signal });
      body = res.redirected ? null : ((await res.json().catch(() => null)) as typeof body);
    } catch {
      return "later";
    } finally {
      window.clearTimeout(timeout);
    }
    // Thrown away while it was being written up.
    if (!(await s.get(id))) return "done";
    if (res.redirected) t.problem = "You're signed out. Sign in again, then come back here to write this up.";
    else if (res.ok && body?.draft) {
      t.state = "draft";
      t.written = body as WrittenUp;
      delete t.problem;
    } else if (body?.error && res.status !== 400) t.problem = body.error;
    else return "later"; // cut off on the way, or the app is restarting
    await s.put(t);
    return "done";
  }, []);

  /** Write up everything waiting on this job, one at a time. */
  const work = useCallback(async () => {
    if (working.current) return;
    working.current = true;
    if (retry.current) window.clearTimeout(retry.current);
    retry.current = null;
    let later = false;
    try {
      for (const t of await refresh()) {
        const s = store.current!;
        if (!mounted.current) break;
        if (t.projectId !== projectId || t.state !== "waiting" || t.problem) continue;
        if (!navigator.onLine) {
          later = true;
          break;
        }
        setBusy(t.id);
        const out = await alone<"done" | "later">(t.id, () => writeUp(s, t.id), "done");
        if (out === "later") {
          later = true;
          break;
        }
        if (mounted.current && (await s.get(t.id))?.state === "draft") cue("answer");
      }
      // One that just went quiet (page reloaded mid-recording) is picked up as soon as it counts as cut off.
      if ((await refresh()).some((t) => t.state === "recording" && t.id !== live.current?.take.id) && mounted.current)
        retry.current = window.setTimeout(() => void work(), BEAT_GONE_MS + 1000);
    } catch (e) {
      console.warn("[voice log]", e);
      later = true;
    } finally {
      working.current = false;
      if (mounted.current) {
        setBusy(null);
        setNoSignal(later);
        if (later) retry.current = window.setTimeout(() => void work(), retryIn(tries.current++));
        else tries.current = 0;
      }
    }
  }, [projectId, refresh, writeUp]);

  useEffect(() => {
    mounted.current = true;
    void work();
    const back = () => {
      tries.current = 0;
      void work();
    };
    const shown = () => document.visibilityState === "visible" && back();
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", shown);
    return () => {
      mounted.current = false;
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", shown);
      if (retry.current) window.clearTimeout(retry.current);
      live.current?.stop(); // leaving the page: what he said so far is kept
    };
  }, [work]);

  async function start() {
    if (starting.current || live.current) return;
    starting.current = true;
    setError(null);
    setRecording("asking");
    let mic: MediaStream | null = null;
    try {
      const s = (store.current ??= await takeStore());
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("This browser can't record. Type the log below.");
      mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
        throw new Error("The microphone is blocked. Allow it for this site in the browser, or type the log below.");
      });
      if (!mounted.current) return mic.getTracks().forEach((t) => t.stop());
      record(s, mic);
    } catch (e) {
      mic?.getTracks().forEach((t) => t.stop());
      if (mounted.current) {
        setRecording("off");
        setError((e as Error).message);
      }
    } finally {
      starting.current = false;
    }
  }

  function record(s: TakeStore, mic: MediaStream) {
    const mime = pickMime();
    const rec = new MediaRecorder(mic, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: BITS });
    const began = Date.now();
    const take: Take = {
      id: crypto.randomUUID(), ownerId, projectId, job, day: todayLocal(), startedAt: began, beat: began, seconds: 0,
      mime: (rec.mimeType || mime || "audio/webm").split(";")[0], state: "recording",
    };
    let n = 0;
    let bytes = 0;
    let lost = false;
    // In order, and finished before the recording counts as done.
    let saving: Promise<unknown> = s.put(take);
    const keep = (fn: () => Promise<unknown>) => {
      saving = saving.then(fn).catch(() => {
        // The phone is full: stop here rather than let him talk to nothing.
        lost = true;
        if (rec.state !== "inactive") rec.stop();
      });
    };
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      const at = n++;
      bytes += e.data.size;
      take.beat = Date.now();
      take.seconds = Math.min(MAX_LOG_SECONDS, Math.round((take.beat - began) / 1000));
      if (take.beat - began >= MAX_LOG_SECONDS * 1000) stop(); // the clock below runs slow in a hidden tab
      const now = { ...take };
      keep(async () => {
        await s.addPart(take.id, at, await e.data.arrayBuffer());
        await s.put(now);
      });
    };
    let awake: { release: () => Promise<void> } | null = null;
    let over = false;
    // A phone that locks itself stops the microphone: keep the screen on while he talks.
    void navigator.wakeLock?.request("screen").then((w) => (over ? void w.release() : (awake = w)), () => {});
    // Nobody talks over him, and "Hey Jarvis" in another window doesn't listen in.
    const release = takeFloor(() => stop());
    const others = crossTabSpeaking(() => {});
    others.announce(true);
    const timer = window.setInterval(() => {
      const secs = Math.floor((Date.now() - began) / 1000);
      setSeconds(secs);
      if (secs >= MAX_LOG_SECONDS) stop();
    }, 250);
    const stop = () => {
      if (rec.state !== "inactive") rec.stop();
    };
    rec.onstop = async () => {
      over = true;
      window.clearInterval(timer);
      mic.getTracks().forEach((t) => t.stop());
      void awake?.release().catch(() => {});
      release();
      others.announce(false);
      others.close();
      await saving;
      if (bytes < 1000) await s.remove(take.id).catch(() => {});
      else {
        take.state = "waiting";
        await s.put(take).catch(() => {});
      }
      live.current = null;
      if (!mounted.current) return;
      setRecording("off");
      if (bytes < 1000) setError("That was too short. Tap Talk, say what happened, then tap Done.");
      else if (lost) setError("This phone is out of space, so the end of that recording may be missing.");
      if (bytes >= 1000) cue("sent");
      void work();
    };
    // A phone call or a pulled headset ends the microphone: keep what was said.
    mic.getAudioTracks().forEach((t) => (t.onended = stop));
    live.current = { take, rec, mic, stop };
    rec.start(1000);
    setSeconds(0);
    setRecording("on");
    cue("listen");
    void navigator.storage?.persist?.().catch(() => {});
  }

  async function change(t: Take) {
    setTakes((l) => l.map((x) => (x.id === t.id ? t : x)));
    await store.current?.put(t).catch(() => {});
  }
  async function drop(id: string) {
    await store.current?.remove(id).catch(() => {});
    await refresh();
  }
  async function again(t: Take) {
    const next = { ...t };
    delete next.problem;
    await change(next);
    void work();
  }
  async function saved(t: Take) {
    await drop(t.id);
    const day = t.written!.draft.log_date;
    router.push(`/projects/${projectId}/logs?edit=${day}&ok=${encodeURIComponent(`Log saved for ${date(day)}. Add photos below if you have any.`)}`);
    router.refresh();
  }

  const here = takes.filter((t) => t.projectId === projectId && t.state !== "recording");
  const elsewhere = takes.filter((t) => t.projectId !== projectId && t.state !== "recording");
  const on = recording === "on";

  return (
    <section className="voice-log" id="talk" aria-label="Daily log by voice" data-jarvis-ignore>
      <div className="vl-talk">
        <JarvisOrb state={on ? "listening" : busy ? "thinking" : "idle"} size={96} />
        <div className="vl-main">
          <span className="jv-mono" role="status">
            {on ? "LISTENING" : recording === "asking" ? "ALLOW THE MICROPHONE" : busy ? "WRITING IT UP" : "DAILY LOG BY VOICE"}
          </span>
          <p className="vl-say">
            {on ? `${clock(seconds)} of ${clock(MAX_LOG_SECONDS)}` : "Say who was here, what got done, and anything that went wrong."}
          </p>
          {!kept && <p className="small">This browser won&apos;t keep recordings, so stay on this page until the log is saved.</p>}
          {!ready && <p className="small">Jarvis isn&apos;t set up to listen yet. Type the log below.</p>}
        </div>
        <button type="button" className={`btn vl-btn${on ? " is-on" : ""}`} disabled={!ready || recording === "asking"} onClick={() => (on ? live.current?.stop() : void start())}>
          {on ? "Done" : "Talk"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {here.map((t) =>
        t.state === "draft" ? (
          <Review key={t.id} take={t} store={store.current!} onDay={logs} onChange={change} onSaved={saved} onDrop={drop} />
        ) : (
          <div key={t.id} className="card stack">
            <strong>
              {date(t.day)}, {clock(t.seconds)} recorded.{" "}
              {t.problem ? "Not written up yet." : busy === t.id ? "Writing it up…" : noSignal ? "No signal. It's safe on this phone." : "Waiting its turn."}
            </strong>
            {t.problem ? <p className="error" style={{ margin: 0 }}>{t.problem}</p> : noSignal && busy !== t.id ? <p className="small muted" style={{ margin: 0 }}>It gets written up by itself when the signal is back and this page is open. You can close the app until then.</p> : null}
            <div className="row">
              {busy !== t.id && <button type="button" className="btn small" onClick={() => void again(t)}>Try now</button>}
              <PlayBack take={t} store={store.current!} />
              <ThrowAway onYes={() => void drop(t.id)} />
            </div>
          </div>
        ),
      )}
      {elsewhere.length > 0 && <Elsewhere takes={elsewhere} onDrop={(id) => void drop(id)} />}
    </section>
  );
}

function Review({ take, store, onDay, onChange, onSaved, onDrop }: {
  take: Take;
  store: TakeStore;
  onDay: LogOnDay[];
  onChange: (t: Take) => Promise<void>;
  onSaved: (t: Take) => Promise<void>;
  onDrop: (id: string) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const w = take.written!;
  const d = w.draft;
  const there = onDay.find((l) => l.log_date === d.log_date);
  // Every change is kept on the phone as it's typed.
  const set = (key: keyof LogDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    void onChange({ ...take, written: { ...w, draft: { ...d, [key]: e.target.value } } });
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation(); // not a page form: SubmitGuard would hold it for 20 seconds
    if (saving) return;
    setSaving(true);
    setError(null);
    const now = JSON.stringify(d);
    try {
      const r = await saveVoiceLog(take.id, take.projectId, d, w.heard);
      if (!r) setError("That didn't go through. Your log is still here: try again.");
      else if (r.error) setError(r.error);
      else if (r.already && take.sent && take.sent !== now) setError("An earlier try did get saved, before your last changes. Make those changes in the day's log below, then throw this copy away.");
      else return await onSaved(take);
    } catch {
      // Lost on the way there or back. Saving again is safe either way.
      await onChange({ ...take, sent: take.sent ?? now });
      setError("No signal. Your log is safe on this phone: tap Save again when you're back in range.");
    }
    setSaving(false);
  }

  return (
    <form className="card stack vl-review" onSubmit={save}>
      <h2 style={{ margin: 0 }}>Check it, fix it, save it</h2>
      {w.check.length > 0 && (
        <div className="notice small">
          <strong>Worth a look</strong>
          <ul>{w.check.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </div>
      )}
      <div className="row">
        <label>Date<input type="date" required value={d.log_date} max={todayLocal()} onChange={set("log_date")} /></label>
        <label>Weather<input value={d.weather} onChange={set("weather")} placeholder="Not mentioned" /></label>
        <label>Temp °F<input type="number" value={d.temp_f} onChange={set("temp_f")} style={{ width: 80 }} /></label>
        <label>Crew on site<input type="number" min="0" value={d.crew_count} onChange={set("crew_count")} style={{ width: 80 }} /></label>
      </div>
      <label>Work done<textarea rows={Math.min(12, Math.max(4, d.work_done.split("\n").length + 2))} value={d.work_done} onChange={set("work_done")} /></label>
      <label>Issues, delays, deliveries<textarea rows={Math.min(8, Math.max(2, d.issues.split("\n").length + 1))} value={d.issues} onChange={set("issues")} /></label>
      {there && (
        <details className="small">
          <summary>{date(d.log_date)} already has a log. This gets added below it.</summary>
          <p style={{ whiteSpace: "pre-wrap" }}>{[there.work_done, there.issues].filter(Boolean).join("\n") || "Only the weather or crew is filled in."}</p>
        </details>
      )}
      <details className="small">
        <summary>What you said</summary>
        <p style={{ whiteSpace: "pre-wrap" }}>{w.heard}</p>
        <PlayBack take={take} store={store} />
      </details>
      {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
      <div className="row">
        <button className="btn primary" disabled={saving}>{saving ? "Saving…" : "Save log"}</button>
        <ThrowAway onYes={() => void onDrop(take.id)} />
      </div>
    </form>
  );
}

/** Hear the recording again. It takes the floor like every other sound here. */
function PlayBack({ take, store }: { take: Take; store: TakeStore }) {
  const [url, setUrl] = useState<string | null>(null);
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    release.current?.();
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  if (!url) return <button type="button" className="btn small" onClick={() => void store.sound(take).then((b) => setUrl(URL.createObjectURL(b)))}>Play it back</button>;
  const quiet = () => {
    release.current?.();
    release.current = null;
  };
  return (
    <audio
      controls
      autoPlay
      src={url}
      onPlay={(e) => {
        const el = e.currentTarget;
        release.current = takeFloor(() => el.pause());
      }}
      onPause={quiet}
      onEnded={quiet}
    />
  );
}

function ThrowAway({ onYes }: { onYes: () => void }) {
  return (
    <details>
      <summary className="small">Throw away</summary>
      <button type="button" className="btn small danger" onClick={onYes}>Yes, delete this recording</button>
    </details>
  );
}

function Elsewhere({ takes, onDrop }: { takes: Take[]; onDrop: (id: string) => void }) {
  return (
    <ul className="vl-else">
      {takes.map((t) => (
        <li key={t.id}>
          <Link href={`/projects/${t.projectId}/logs#talk`}>Not saved yet: {t.job}, {date(t.day)}</Link>
          <ThrowAway onYes={() => onDrop(t.id)} />
        </li>
      ))}
    </ul>
  );
}

/** On Today: a way straight to the Talk button for each job being built. */
export function DailyLogButton({ jobs }: { jobs: { id: string; name: string; logged: boolean }[] }) {
  if (!jobs.length) return null;
  const to = (j: { id: string }) => `/projects/${j.id}/logs#talk`;
  if (jobs.length === 1) return <Link className="jv-sq" href={to(jobs[0])}>{jobs[0].logged ? "\u2713 " : ""}Daily log</Link>;
  return (
    <Pop label={"Daily log \u25be"} className="jv-log">
      {jobs.map((j) => <Link key={j.id} href={to(j)}>{j.logged ? "\u2713 " : ""}{j.name}</Link>)}
    </Pop>
  );
}

/** On Today: any recorded log that isn't saved yet. Nothing when there's none. */
export function UnsavedLogs({ ownerId }: { ownerId: string }) {
  const [takes, setTakes] = useState<Take[]>([]);
  const load = useCallback(async () => {
    const all = await (await takeStore()).all(ownerId).catch(() => []);
    // One still being recorded in another tab isn't waiting on anybody.
    setTakes(all.filter((t) => t.state !== "recording" || cutOff(t, Date.now())));
  }, [ownerId]);
  useEffect(() => void load(), [load]);
  if (!takes.length) return null;
  return (
    <section className="card vl-strip" aria-label="Daily logs not saved yet">
      <Elsewhere takes={takes} onDrop={(id) => void takeStore().then((s) => s.remove(id)).then(load)} />
    </section>
  );
}
