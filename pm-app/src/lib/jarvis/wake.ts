/*
 * "Hey Jarvis" (owner only, opt-in, Today page only).
 *
 * Listens with the browser's own speech recognition, on this device
 * (processLocally) when the browser can. Where it can't (Edge, or Chrome without
 * the model), it uses the browser's online speech service instead: the owner
 * chose that (Dec 22, 2026), and the switch says so while it's in use. Then what
 * the mic hears goes to the browser maker (Google or Microsoft) to be turned into
 * words. Job Manager keeps nothing it hears; only the words after "Hey Jarvis"
 * go to Jarvis, the same as a typed question.
 *
 * WakeListener owns the one recognizer. The page tells it when to hold off
 * (recording, thinking, Jarvis talking, tab hidden) and it does the rest:
 * stale callbacks are ignored, unexpected ends restart with backoff, a blocked
 * microphone stops it for good, and only one tab listens at a time.
 */

/** Longest question passed on, the same as the typed box. */
export const MAX_QUESTION = 500;
/** Wait after Jarvis stops talking (or anything else that paused listening) before listening again. */
export const COOLDOWN_MS = 1000;
export const BACKOFF_START_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
/** A session that ran this long before ending was a normal end, not a failure. */
export const HEALTHY_RUN_MS = 10_000;

export const LANG = "en-US";
export const ONLINE_NOTE =
  "Using the browser's online speech (Google or Microsoft hears the mic while this is on).";
export const CANT_LISTEN =
  "This browser can't listen for Hey Jarvis. Use Chrome or Edge, or tap Talk instead.";
export const MIC_BLOCKED =
  "The microphone is blocked, so Hey Jarvis is off. Allow the microphone for this site, then turn Hey Jarvis back on.";
export const NO_MIC = "No microphone found, so Hey Jarvis is off.";

// Speech engines often hear "Jarvis" as "Jervis", "Travis" or "Jarvas"; those count too.
const WAKE =
  /^[\s\p{P}]*(?:hey|hi|okay|ok|a)[\s\p{P}]*(?:jarvis|jervis|jarvas|travis|jarvus|javis)(?![\p{L}\p{N}'’])[\s\p{P}]*/iu;
/** How long after a bare "Hey Jarvis" the next thing said counts as the question. */
export const WAKE_WINDOW_MS = 8000;

/** "Hey Jarvis" said alone (the question comes after a pause). */
export function isBareWake(transcript: string): boolean {
  const s = transcript.normalize("NFKC").replace(/\s+/g, " ");
  const m = WAKE.exec(s);
  return !!m && s.slice(m[0].length).replace(/[\s\p{P}]/gu, "").length < 3;
}

/**
 * The question after the wake phrase, or null. The phrase must start what was
 * said ("Hey Jarvis, what's on today?"); "...and hey Jarvis..." mid-sentence
 * doesn't count. Under 3 characters after it ("Hey Jarvis.") is ignored.
 */
export function extractWakeQuestion(transcript: string): string | null {
  const s = transcript.normalize("NFKC").replace(/\s+/g, " ");
  const m = WAKE.exec(s);
  if (!m) return null;
  const rest = s.slice(m[0].length).trim();
  if (rest.replace(/[\s\p{P}]/gu, "").length < 3) return null;
  return rest.slice(0, MAX_QUESTION);
}

/* ------------------------------------------------------------------------ */
/* The parts of the Web Speech API used here (kept small so tests can fake it). */

export type Availability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";
export type RecognitionOptions = { langs: string[]; processLocally: boolean };

export interface RecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: { transcript: string };
}
export interface RecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [i: number]: RecognitionResultLike;
  };
}
export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  onresult: ((e: RecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
export interface RecognitionCtor {
  new (): RecognitionLike;
  prototype: object;
  available?: (o: RecognitionOptions) => Promise<Availability | string>;
  install?: (o: RecognitionOptions) => Promise<boolean>;
}

/** The recognizer class only if it can run on the device; otherwise undefined. */
export function onDeviceRecognition(w: unknown): RecognitionCtor | undefined {
  const g = w as
    | {
        SpeechRecognition?: RecognitionCtor;
        webkitSpeechRecognition?: RecognitionCtor;
      }
    | undefined;
  for (const C of [g?.SpeechRecognition, g?.webkitSpeechRecognition]) {
    if (
      typeof C === "function" &&
      typeof C.available === "function" &&
      C.prototype &&
      "processLocally" in C.prototype
    )
      return C;
  }
  return undefined;
}

/** Any speech recognizer the browser has, on-device or not (for the online fallback). */
export function anyRecognition(w: unknown): RecognitionCtor | undefined {
  const g = w as
    | {
        SpeechRecognition?: RecognitionCtor;
        webkitSpeechRecognition?: RecognitionCtor;
      }
    | undefined;
  for (const C of [g?.SpeechRecognition, g?.webkitSpeechRecognition])
    if (typeof C === "function") return C;
  return undefined;
}

/* ------------------------------------------------------------------------ */

export type WakeStatus =
  | "off"
  | "checking"
  | "installing"
  | "listening"
  | "paused"
  | "other-tab";
export type EnableResult = "on" | "unsupported" | "cancelled" | "needs-tap";

/** Waits for this tab's turn to listen; resolves with the release function. Rejects if the signal aborts first. */
export type TabLock = (signal: AbortSignal) => Promise<() => void>;

export type WakeOptions = {
  Recognition: RecognitionCtor | undefined;
  /** The browser's online recognizer, used when on-device listening isn't possible. */
  Online?: RecognitionCtor;
  onQuestion: (question: string) => void;
  /** "Hey Jarvis" heard on its own: he's waiting for the question. */
  onWake?: () => void;
  onStatus?: (status: WakeStatus) => void;
  /** Listening stopped for good (microphone blocked, model gone). The switch should go off. */
  onFatal?: (message: string) => void;
  lock?: TabLock;
  /**
   * Checked before every start and lock request: the owner's saved choice, which
   * another tab may have turned off. False means don't listen.
   */
  allowed?: () => boolean;
};

const OPTS: RecognitionOptions = { langs: [LANG], processLocally: true };

export class WakeListener {
  private readonly o: WakeOptions;
  private enabled = false;
  private enabling = 0;
  private enableTurn = 0;
  private installing = false;
  private visible = true;
  private verified = true;
  private destroyed = false;
  private readonly holds = new Set<string>();
  private rec: RecognitionLike | null = null;
  private startedAt = 0;
  private heard = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoff = BACKOFF_START_MS;
  private lockAsk: AbortController | null = null;
  private release: (() => void) | null = null;
  private last: WakeStatus | null = null;
  private online = false;
  private armedUntil = 0;

  /** True while listening through the browser's online speech service. */
  get isOnline(): boolean {
    return this.enabled && this.online;
  }

  constructor(o: WakeOptions) {
    this.o = o;
  }

  get status(): WakeStatus {
    if (!this.enabled)
      return this.enabling
        ? this.installing
          ? "installing"
          : "checking"
        : "off";
    if (!this.visible || !this.verified) return "paused";
    if (!this.hasTurn()) return "other-tab";
    if (this.holds.size) return "paused";
    return "listening";
  }

  /**
   * Turn listening on. With install (a tap on the switch) it may download the
   * on-device speech model first; without it (page load) it only starts if the
   * model is already there. Never starts unless the browser says it can listen
   * on the device.
   */
  async enable({ install }: { install: boolean }): Promise<EnableResult> {
    if (this.destroyed) return "cancelled";
    if (this.enabled) return "on";
    const turn = ++this.enableTurn;
    const C = this.o.Recognition;
    const goOnline = (): EnableResult => {
      if (!this.o.Online) return "unsupported";
      this.online = true;
      this.enabled = true;
      this.backoff = BACKOFF_START_MS;
      this.update(0);
      return "on";
    };
    this.online = false;
    if (
      !C ||
      typeof C.available !== "function" ||
      !("processLocally" in C.prototype)
    ) {
      const r = goOnline();
      this.emit();
      return r;
    }
    this.enabling++;
    this.installing = false;
    this.emit();
    try {
      let a = await C.available(OPTS).catch(() => "unavailable");
      if (turn !== this.enableTurn || this.destroyed) return "cancelled";
      if (a === "downloadable" || a === "downloading") {
        if (!install || typeof C.install !== "function")
          return this.o.Online ? goOnline() : "needs-tap";
        this.installing = true;
        this.emit();
        const ok = await C.install(OPTS).catch(() => false);
        if (turn !== this.enableTurn || this.destroyed) return "cancelled";
        a = ok
          ? await C.available(OPTS).catch(() => "unavailable")
          : "unavailable";
        if (turn !== this.enableTurn || this.destroyed) return "cancelled";
      }
      if (a !== "available") return goOnline();
      this.enabled = true;
      this.backoff = BACKOFF_START_MS;
      this.update(0);
      return "on";
    } finally {
      this.enabling--;
      if (!this.enabling) this.installing = false;
      this.emit();
    }
  }

  /** Turn listening off (the switch). Cancels a check or install in progress. */
  disable() {
    this.enableTurn++;
    this.enabled = false;
    this.update(0);
  }

  /** Hold off while something else needs the mic or Jarvis is talking. Releasing waits COOLDOWN_MS. */
  setHold(reason: string, on: boolean) {
    if (on === this.holds.has(reason)) return;
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    this.update(on ? 0 : COOLDOWN_MS);
  }

  /** Only listen while the page is visible. */
  setVisible(v: boolean) {
    if (v === this.visible) return;
    this.visible = v;
    this.update(0);
  }

  /**
   * False while the page is checking who is signed in. Unlike a hold, it also gives
   * up the tab lock, so a check that never answers can't keep other tabs waiting.
   */
  setVerified(v: boolean) {
    if (v === this.verified) return;
    this.verified = v;
    this.update(0);
  }

  /** Page gone: stop, give up the tab lock, never start again. */
  destroy() {
    this.destroyed = true;
    this.disable();
  }

  /* -------------------------------------------------------------------- */

  private hasTurn() {
    return !this.o.lock || this.release !== null;
  }

  private wanted() {
    return (
      this.enabled &&
      !this.destroyed &&
      this.visible &&
      this.verified &&
      (this.o.allowed?.() ?? true)
    );
  }

  private shouldRun() {
    return this.wanted() && this.hasTurn() && this.holds.size === 0;
  }

  private update(delay: number) {
    this.syncLock();
    if (!this.shouldRun()) {
      this.clearTimer();
      this.stopRec();
    } else if (!this.rec && !this.timer) {
      this.schedule(delay);
    }
    this.emit();
  }

  private emit() {
    const s = this.status;
    if (s === this.last) return;
    this.last = s;
    this.o.onStatus?.(s);
  }

  private syncLock() {
    const want = this.wanted();
    const lock = this.o.lock;
    if (!lock) return;
    if (!want) {
      this.lockAsk?.abort();
      this.lockAsk = null;
      const r = this.release;
      this.release = null;
      r?.();
      return;
    }
    if (this.release || this.lockAsk) return;
    const ask = new AbortController();
    this.lockAsk = ask;
    lock(ask.signal).then(
      (release) => {
        if (this.lockAsk !== ask) {
          release();
          return;
        }
        this.lockAsk = null;
        this.release = release;
        this.update(0);
      },
      () => {
        if (this.lockAsk === ask) this.lockAsk = null;
      },
    );
  }

  private schedule(delay: number) {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start();
    }, delay);
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Stop on purpose. The old recognizer's callbacks are ignored from here on. */
  private stopRec() {
    const r = this.rec;
    this.rec = null;
    if (!r) return;
    r.onresult = null;
    r.onerror = null;
    r.onend = null;
    try {
      r.abort();
    } catch {}
  }

  private fatal(message: string) {
    this.stopRec();
    this.disable();
    this.o.onFatal?.(message);
  }

  private start(): void {
    if (!this.shouldRun() || this.rec) return;
    const C = this.online ? this.o.Online : this.o.Recognition;
    if (!C) return this.fatal(CANT_LISTEN);
    const r = new C();
    r.lang = LANG;
    r.continuous = true;
    r.interimResults = false;
    r.maxAlternatives = 1;
    if (!this.online) {
      r.processLocally = true;
      // Fail closed: if the browser didn't take "on this device only", don't listen on-device.
      if (r.processLocally !== true || !("processLocally" in C.prototype)) {
        if (!this.o.Online) return this.fatal(CANT_LISTEN);
        // The browser won't listen on the device after all: use its online speech (owner's choice).
        this.online = true;
        this.emit();
        return this.start();
      }
    }
    this.rec = r;
    this.heard = false;
    this.startedAt = Date.now();
    let handled = -1;
    r.onresult = (e) => {
      for (
        let i = Math.max(e.resultIndex, handled + 1);
        i < e.results.length;
        i++
      ) {
        if (this.rec !== r) return; // stopped while handling an earlier result
        const res = e.results[i];
        if (!res?.isFinal) continue;
        handled = i;
        this.heard = true;
        this.backoff = BACKOFF_START_MS;
        const said = res[0]?.transcript ?? "";
        const q = extractWakeQuestion(said);
        if (q) {
          this.armedUntil = 0;
          this.o.onQuestion(q);
        } else if (isBareWake(said)) {
          this.armedUntil = Date.now() + WAKE_WINDOW_MS;
          this.o.onWake?.();
        } else if (this.armedUntil && Date.now() <= this.armedUntil) {
          this.armedUntil = 0;
          const rest = said.trim().slice(0, MAX_QUESTION);
          if (rest.replace(/[\s\p{P}]/gu, "").length >= 3)
            this.o.onQuestion(rest);
        }
      }
    };
    r.onerror = (e) => {
      if (this.rec !== r) return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed")
        this.fatal(MIC_BLOCKED);
      else if (
        e.error === "language-not-supported" &&
        !this.online &&
        this.o.Online
      ) {
        // The on-device model can't do English here: switch to online speech and start again.
        this.online = true;
        this.stopRec();
        this.emit();
        this.update(0);
      } else if (e.error === "language-not-supported") this.fatal(CANT_LISTEN);
      else if (e.error === "audio-capture") this.fatal(NO_MIC);
      // Anything else ("no-speech", "network", "aborted"...): onend follows and restarts it.
    };
    r.onend = () => {
      if (this.rec !== r) return;
      this.rec = null;
      this.restartLater();
    };
    try {
      r.start();
    } catch {
      if (this.rec === r) {
        this.rec = null;
        this.restartLater();
      }
    }
  }

  /** Ended without being asked to: try again, waiting longer each time it fails quickly. */
  private restartLater() {
    if (!this.shouldRun()) return this.update(0);
    const healthy = this.heard || Date.now() - this.startedAt >= HEALTHY_RUN_MS;
    if (healthy) this.backoff = BACKOFF_START_MS;
    const wait = this.backoff;
    if (!healthy) this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this.schedule(wait);
  }
}

/** Longest a talking tab can hold the others off without saying it's done (a tab that crashed mid-answer). */
export const MAX_SPEAKING_MS = 120_000;

/**
 * Tells other tabs when this one is playing Jarvis's voice, and reports when any
 * other tab is, so a tab that's listening holds off while another tab talks.
 */
export function crossTabSpeaking(
  onOthers: (speaking: boolean) => void,
  name = "jm-jarvis-speaking",
) {
  if (typeof BroadcastChannel === "undefined")
    return { announce: (speaking: boolean) => void speaking, close: () => {} };
  const me = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ch = new BroadcastChannel(name);
  const others = new Map<string, ReturnType<typeof setTimeout>>();
  let saying = false;
  let was = false;
  const report = () => {
    const now = others.size > 0;
    if (now !== was) onOthers((was = now));
  };
  ch.onmessage = (e: MessageEvent) => {
    const { from, speaking, hello } = (e.data ?? {}) as {
      from?: unknown;
      speaking?: unknown;
      hello?: unknown;
    };
    if (typeof from !== "string" || from === me) return;
    if (hello === true) {
      // A tab that just opened asks who's talking.
      if (saying) post(true);
      return;
    }
    clearTimeout(others.get(from));
    others.delete(from);
    if (speaking === true) {
      others.set(
        from,
        setTimeout(() => {
          others.delete(from);
          report();
        }, MAX_SPEAKING_MS),
      );
    }
    report();
  };
  const post = (msg: boolean | "hello") => {
    try {
      ch.postMessage(
        msg === "hello"
          ? { from: me, hello: true }
          : { from: me, speaking: msg },
      );
    } catch {}
  };
  const announce = (speaking: boolean) => {
    if (speaking === saying) return;
    saying = speaking;
    post(speaking);
  };
  post("hello");
  return {
    announce,
    close: () => {
      announce(false);
      ch.close();
      others.forEach((t) => clearTimeout(t));
      others.clear();
    },
  };
}

/** One listening tab at a time, using the browser's Web Locks. Undefined if not supported. */
export function browserTabLock(name = "jm-hey-jarvis"): TabLock | undefined {
  const locks =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (!locks?.request) return undefined;
  return (signal) =>
    new Promise((resolve, reject) => {
      locks
        .request(
          name,
          { signal },
          () => new Promise<void>((done) => resolve(() => done())),
        )
        .catch(reject);
    });
}

export const SIGNED_OUT = "You're signed out, so Hey Jarvis is off.";

export type SessionVerdict = "in" | "out" | "unknown";

/**
 * Reads GET /jarvis/wake: "in" only when this card's owner is the one signed in now;
 * "out" when nobody is, or someone else is; "unknown" when the server couldn't tell.
 */
export async function sessionVerdict(
  res: {
    type: string;
    redirected: boolean;
    status: number;
    ok: boolean;
    json(): Promise<unknown>;
  },
  ownerId: string,
): Promise<SessionVerdict> {
  if (
    res.type === "opaqueredirect" ||
    res.redirected ||
    res.status === 401 ||
    res.status === 403
  )
    return "out";
  if (!res.ok) return "unknown";
  const j = (await res.json().catch(() => null)) as {
    id?: unknown;
    owner?: unknown;
  } | null;
  if (!j || typeof j.id !== "string") return "unknown";
  return j.id === ownerId && j.owner === true ? "in" : "out";
}
