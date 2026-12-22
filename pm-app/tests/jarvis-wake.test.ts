// "Hey Jarvis": the wake phrase, and the listener's state machine against a fake
// on-device recognizer (never constructed when off, on-device only, pauses and
// restarts, one question per utterance, one tab at a time).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  CANT_LISTEN,
  COOLDOWN_MS,
  extractWakeQuestion,
  isBareWake,
  WAKE_WINDOW_MS,
  MIC_BLOCKED,
  crossTabSpeaking,
  onDeviceRecognition,
  anyRecognition,
  sessionVerdict,
  WakeListener,
  type Availability,
  type RecognitionEventLike,
  type RecognitionLike,
  type TabLock,
  type WakeStatus,
} from "@/lib/jarvis/wake";

describe("extractWakeQuestion", () => {
  it("takes the question after a wake phrase that starts the utterance", () => {
    expect(extractWakeQuestion("Hey Jarvis what's on today")).toBe(
      "what's on today",
    );
    expect(
      extractWakeQuestion(
        "hey, Jarvis. When does framing start at Birch Cove?",
      ),
    ).toBe("When does framing start at Birch Cove?");
    expect(extractWakeQuestion("  OK Jarvis, who's on site?")).toBe(
      "who's on site?",
    );
    expect(extractWakeQuestion("Okay Jarvis read my list")).toBe(
      "read my list",
    );
    expect(extractWakeQuestion("Hi Jarvis! Any bids due?")).toBe(
      "Any bids due?",
    );
    expect(extractWakeQuestion("Hey   Jarvis —  what's late?")).toBe(
      "what's late?",
    );
  });

  it("ignores the phrase mid-sentence, other names, and too-short questions", () => {
    expect(extractWakeQuestion("I told him hey Jarvis what's up")).toBeNull();
    expect(extractWakeQuestion("what's on today")).toBeNull();
    expect(extractWakeQuestion("Hey Jarvisson, what's on today")).toBeNull();
    expect(extractWakeQuestion("Hey Jarvis's truck is outside")).toBeNull();
    expect(extractWakeQuestion("Hey Jarvis.")).toBeNull();
    expect(extractWakeQuestion("Hey Jarvis")).toBeNull();
    expect(extractWakeQuestion("Hey Jarvis, ok")).toBeNull();
    expect(extractWakeQuestion("Hey Jarvis ...?!")).toBeNull();
    expect(extractWakeQuestion("")).toBeNull();
    expect(extractWakeQuestion("Jarvis what's on today")).toBeNull();
  });

  it("caps the question at the typed-box length", () => {
    expect(extractWakeQuestion(`Hey Jarvis ${"a".repeat(900)}`)!.length).toBe(
      500,
    );
  });
});

/* ------------------------------------------------------------------------ */

type FakeRec = RecognitionLike & {
  started: boolean;
  aborted: boolean;
  processLocallyAtStart: unknown;
};

function fakeApi(
  opts: {
    availability?: Availability[];
    install?: () => Promise<boolean>;
    keepsLocal?: boolean;
  } = {},
) {
  const made: FakeRec[] = [];
  const avail = [...(opts.availability ?? ["available"])];
  class Fake implements RecognitionLike {
    lang = "";
    continuous = false;
    interimResults = true;
    maxAlternatives = 5;
    private local = false;
    started = false;
    aborted = false;
    processLocallyAtStart: unknown = undefined;
    onresult: RecognitionLike["onresult"] = null;
    onerror: RecognitionLike["onerror"] = null;
    onend: RecognitionLike["onend"] = null;
    constructor() {
      made.push(this as unknown as FakeRec);
    }
    get processLocally() {
      return this.local;
    }
    set processLocally(v: boolean) {
      // A browser that won't honour on-device-only drops the setting.
      if (opts.keepsLocal !== false) this.local = v;
    }
    start() {
      if (this.started) throw new Error("InvalidStateError");
      this.started = true;
      this.processLocallyAtStart = this.processLocally;
    }
    abort() {
      this.aborted = true;
    }
    static available = vi.fn(async () =>
      avail.length > 1 ? avail.shift()! : avail[0],
    );
    static install = vi.fn(opts.install ?? (async () => true));
  }
  return { Fake, made, last: () => made[made.length - 1] };
}

function finals(
  resultIndex: number,
  ...items: Array<[string, boolean]>
): RecognitionEventLike {
  const results = items.map(([t, isFinal]) =>
    Object.assign([{ transcript: t }], { isFinal }),
  );
  return { resultIndex, results } as unknown as RecognitionEventLike;
}

function listener(api: ReturnType<typeof fakeApi>, lock?: TabLock) {
  const asked: string[] = [];
  const statuses: WakeStatus[] = [];
  const fatal: string[] = [];
  const w = new WakeListener({
    Recognition: api.Fake,
    lock,
    onQuestion: (q) => asked.push(q),
    onStatus: (s) => statuses.push(s),
    onFatal: (m) => fatal.push(m),
  });
  return { w, asked, statuses, fatal };
}

async function on(w: WakeListener, install = true) {
  const r = await w.enable({ install });
  await vi.advanceTimersByTimeAsync(0);
  return r;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("WakeListener", () => {
  it("never makes a recognizer while it's off", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    w.setVisible(false);
    w.setVisible(true);
    w.setHold("busy", true);
    w.setHold("busy", false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(0);
    expect(api.Fake.available).not.toHaveBeenCalled();
    expect(w.status).toBe("off");
  });

  it("starts on the device only, set up for one continuous final-only stream", async () => {
    const api = fakeApi();
    const { w, statuses } = listener(api);
    expect(await on(w)).toBe("on");
    expect(api.Fake.available).toHaveBeenCalledWith({
      langs: ["en-US"],
      processLocally: true,
    });
    expect(api.made).toHaveLength(1);
    const r = api.last();
    expect(r.started).toBe(true);
    expect(r.processLocallyAtStart).toBe(true);
    expect(r).toMatchObject({
      lang: "en-US",
      continuous: true,
      interimResults: false,
      maxAlternatives: 1,
    });
    expect(statuses).toEqual(["checking", "listening"]);
  });

  it("fails closed: no start when the browser drops processLocally", async () => {
    const api = fakeApi({ keepsLocal: false });
    const { w, fatal } = listener(api);
    await on(w);
    expect(api.made.every((r) => !r.started)).toBe(true);
    expect(fatal).toEqual([CANT_LISTEN]);
    expect(w.status).toBe("off");
  });

  it("doesn't start when on-device recognition is unavailable or missing", async () => {
    const api = fakeApi({ availability: ["unavailable"] });
    expect(await on(listener(api).w)).toBe("unsupported");
    expect(api.made).toHaveLength(0);

    const none = new WakeListener({
      Recognition: undefined,
      onQuestion: () => {},
    });
    expect(await none.enable({ install: true })).toBe("unsupported");

    // A recognizer with no on-device option is treated as missing.
    class CloudOnly {
      static available = async () => "available";
    }
    expect(
      onDeviceRecognition({ SpeechRecognition: CloudOnly }),
    ).toBeUndefined();
    expect(onDeviceRecognition({})).toBeUndefined();
    expect(
      onDeviceRecognition({ SpeechRecognition: fakeApi().Fake }),
    ).toBeDefined();
  });

  it("falls back to the browser's online speech when on-device isn't possible (owner's choice)", async () => {
    const online = fakeApi();
    // No on-device recognizer at all (Edge): listens online, without asking for processLocally.
    const asked: string[] = [];
    const w = new WakeListener({
      Recognition: undefined,
      Online: online.Fake,
      onQuestion: (q) => asked.push(q),
    });
    expect(await on(w)).toBe("on");
    expect(w.isOnline).toBe(true);
    expect(w.status).toBe("listening");
    const r = online.last();
    expect(r.started).toBe(true);
    expect(r.processLocallyAtStart).toBe(false);
    r.onresult!(finals(0, ["Hey Jarvis, status report", true]));
    expect(asked).toEqual(["status report"]);

    // On-device exists but the model isn't there and there was no tap: online, not "needs-tap".
    const local = fakeApi({ availability: ["downloadable"] });
    const online2 = fakeApi();
    const w2 = new WakeListener({
      Recognition: local.Fake,
      Online: online2.Fake,
      onQuestion: () => {},
    });
    expect(await on(w2, false)).toBe("on");
    expect(w2.isOnline).toBe(true);
    expect(local.made).toHaveLength(0);

    // On-device available: always preferred.
    const local3 = fakeApi();
    const w3 = new WakeListener({
      Recognition: local3.Fake,
      Online: fakeApi().Fake,
      onQuestion: () => {},
    });
    expect(await on(w3)).toBe("on");
    expect(w3.isOnline).toBe(false);
    expect(local3.last().processLocallyAtStart).toBe(true);

    expect(anyRecognition({ webkitSpeechRecognition: online.Fake })).toBe(
      online.Fake,
    );
    expect(anyRecognition({})).toBeUndefined();
  });

  it("a bare Hey Jarvis waits for the question, and counts common mishearings", async () => {
    expect(extractWakeQuestion("Hey Jervis, what's late?")).toBe(
      "what's late?",
    );
    expect(extractWakeQuestion("hey Travis status report")).toBe(
      "status report",
    );
    expect(isBareWake("Hey Jarvis")).toBe(true);
    expect(isBareWake("Hey Jarvis, what's late?")).toBe(false);
    expect(isBareWake("what's late")).toBe(false);

    const api = fakeApi();
    const wakes: number[] = [];
    const asked: string[] = [];
    const w = new WakeListener({
      Recognition: api.Fake,
      onQuestion: (q) => asked.push(q),
      onWake: () => wakes.push(1),
    });
    await on(w);
    const r = api.last();
    r.onresult!(finals(0, ["Hey Jarvis", true]));
    expect(wakes).toHaveLength(1);
    r.onresult!(finals(1, ["Hey Jarvis", true], ["what's on today", true]));
    expect(asked).toEqual(["what's on today"]);
    // Only once, and only inside the window.
    r.onresult!(
      finals(
        2,
        ["Hey Jarvis", true],
        ["what's on today", true],
        ["something else", true],
      ),
    );
    expect(asked).toHaveLength(1);
    r.onresult!(
      finals(
        3,
        ["Hey Jarvis", true],
        ["what's on today", true],
        ["something else", true],
        ["hey jarvis", true],
      ),
    );
    await vi.advanceTimersByTimeAsync(WAKE_WINDOW_MS + 1);
    r.onresult!(
      finals(
        4,
        ["Hey Jarvis", true],
        ["what's on today", true],
        ["something else", true],
        ["hey jarvis", true],
        ["too late now", true],
      ),
    );
    expect(asked).toHaveLength(1);
  });

  it("switches to online speech when the device can't do English, if allowed", async () => {
    const local = fakeApi();
    const online = fakeApi();
    const w = new WakeListener({
      Recognition: local.Fake,
      Online: online.Fake,
      onQuestion: () => {},
    });
    await on(w);
    local.last().onerror!({ error: "language-not-supported" } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(w.isOnline).toBe(true);
    expect(online.last().started).toBe(true);
  });

  it("installs the model when needed, but only from a tap", async () => {
    const api = fakeApi({ availability: ["downloadable", "available"] });
    expect(await on(listener(api).w, false)).toBe("needs-tap");
    expect(api.Fake.install).not.toHaveBeenCalled();
    expect(api.made).toHaveLength(0);

    const api2 = fakeApi({ availability: ["downloadable", "available"] });
    const { w, statuses } = listener(api2);
    expect(await on(w)).toBe("on");
    expect(api2.Fake.install).toHaveBeenCalledWith({
      langs: ["en-US"],
      processLocally: true,
    });
    expect(statuses).toEqual(["checking", "installing", "listening"]);
    expect(api2.last().started).toBe(true);
  });

  it("stays off when the install is rejected or fails", async () => {
    const api = fakeApi({
      availability: ["downloadable"],
      install: async () => Promise.reject(new Error("no")),
    });
    const { w } = listener(api);
    expect(await on(w)).toBe("unsupported");
    expect(api.made).toHaveLength(0);
    expect(w.status).toBe("off");

    const api2 = fakeApi({
      availability: ["downloading"],
      install: async () => false,
    });
    expect(await on(listener(api2).w)).toBe("unsupported");
    expect(api2.made).toHaveLength(0);
  });

  it("switching off during the install cancels it", async () => {
    let finish!: (ok: boolean) => void;
    const api = fakeApi({
      availability: ["downloadable", "available"],
      install: () => new Promise((r) => (finish = r)),
    });
    const { w } = listener(api);
    const pending = w.enable({ install: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(w.status).toBe("installing");
    w.disable();
    finish(true);
    expect(await pending).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.made).toHaveLength(0);
    expect(w.status).toBe("off");
  });

  it("asks once per final result, ignoring interim and repeated results", async () => {
    const api = fakeApi();
    const { w, asked } = listener(api);
    await on(w);
    const r = api.last();
    r.onresult!(finals(0, ["hey jarvis what's on today", false]));
    expect(asked).toEqual([]);
    r.onresult!(finals(0, ["hey jarvis what's on today", true]));
    // The same result again (resultIndex didn't move) is not a new question.
    r.onresult!(finals(0, ["hey jarvis what's on today", true]));
    r.onresult!(
      finals(
        0,
        ["hey jarvis what's on today", true],
        ["just talking", true],
        ["hey jarvis any bids due", true],
      ),
    );
    expect(asked).toEqual(["what's on today", "any bids due"]);
  });

  it("the page's hold after the first question stops the rest of a batch", async () => {
    const api = fakeApi();
    const asked: string[] = [];
    const w: WakeListener = new WakeListener({
      Recognition: api.Fake,
      onQuestion: (q) => {
        asked.push(q);
        w.setHold("busy", true); // what JarvisTalk's send() does
      },
    });
    await on(w);
    const r = api.last();
    r.onresult!(finals(0, ["hey jarvis one", true], ["hey jarvis two", true]));
    expect(asked).toEqual(["one"]);
    expect(r.aborted).toBe(true);
    // Late callbacks from the aborted recognizer do nothing.
    r.onresult?.(finals(1, ["hey jarvis two", true]));
    expect(asked).toEqual(["one"]);
  });

  it("pauses while Jarvis talks and resumes after a cooldown", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    const first = api.last();
    w.setHold("busy", true);
    expect(first.aborted).toBe(true);
    expect(w.status).toBe("paused");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.made).toHaveLength(1);
    w.setHold("busy", false);
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS - 1);
    expect(api.made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.made).toHaveLength(2);
    expect(api.last().started).toBe(true);
    expect(w.status).toBe("listening");
  });

  it("tap-to-talk takes the mic: a stale end from the aborted recognizer doesn't restart it", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    const r = api.last();
    const onend = r.onend!;
    w.setHold("busy", true); // tap-to-talk starting
    onend(); // the browser's late end event for the aborted session
    r.onerror?.({ error: "aborted" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(1);
    w.setHold("busy", false); // recording sent, answer played
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
    expect(api.made).toHaveLength(2);
  });

  it("restarts after an unexpected end, backing off from 1 s to 30 s, and resets after a good result", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const before = api.made.length;
      api.last().onend!();
      let waited = 0;
      while (api.made.length === before) {
        await vi.advanceTimersByTimeAsync(500);
        waited += 500;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([
      1000,
      2000,
      4000,
      8000,
      16000,
      BACKOFF_MAX_MS,
      BACKOFF_MAX_MS,
    ]);
    api.last().onresult!(finals(0, ["just talking", true]));
    api.last().onend!();
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.last().started).toBe(true);
  });

  it("a session that ran a long time counts as healthy", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    api.last().onend!();
    await vi.advanceTimersByTimeAsync(1000);
    api.last().onend!();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(15_000);
    const n = api.made.length;
    api.last().onend!();
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.made.length).toBe(n + 1);
  });

  it("stops for good when the microphone is blocked", async () => {
    for (const error of ["not-allowed", "service-not-allowed"]) {
      const api = fakeApi();
      const { w, fatal } = listener(api);
      await on(w);
      const r = api.last();
      r.onerror?.({ error });
      r.onend?.();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.made).toHaveLength(1);
      expect(r.aborted).toBe(true);
      expect(fatal).toEqual([MIC_BLOCKED]);
      expect(w.status).toBe("off");
      // Unpausing doesn't bring it back.
      w.setHold("busy", true);
      w.setHold("busy", false);
      w.setVisible(false);
      w.setVisible(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.made).toHaveLength(1);
    }
  });

  it("hiding the page or leaving it during a pending restart cancels the restart", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    api.last().onend!();
    w.setVisible(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(1);
    w.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.made).toHaveLength(2);

    api.last().onend!();
    w.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(2);
    w.setVisible(false);
    w.setVisible(true);
    expect(await w.enable({ install: true })).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(2);
  });

  it("hiding the page aborts the running recognizer", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    w.setVisible(false);
    expect(api.last().aborted).toBe(true);
    expect(w.status).toBe("paused");
  });

  it("switching off aborts and never restarts", async () => {
    const api = fakeApi();
    const { w } = listener(api);
    await on(w);
    const r = api.last();
    w.disable();
    expect(r.aborted).toBe(true);
    r.onend?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(1);
  });

  it("only one tab listens: the second waits for the lock", async () => {
    // A tiny in-memory lock in place of navigator.locks.
    let holder: object | null = null;
    const queue: Array<() => void> = [];
    const lock: TabLock = (signal) =>
      new Promise((resolve, reject) => {
        const me = {};
        const grant = () => {
          holder = me;
          resolve(() => {
            if (holder !== me) return;
            holder = null;
            queue.shift()?.();
          });
        };
        if (!holder) return grant();
        queue.push(grant);
        signal.addEventListener("abort", () => {
          const i = queue.indexOf(grant);
          if (i >= 0) queue.splice(i, 1);
          reject(new Error("aborted"));
        });
      });
    const a = fakeApi();
    const b = fakeApi();
    const tabA = listener(a, lock);
    const tabB = listener(b, lock);
    await on(tabA.w);
    await on(tabB.w);
    expect(a.made).toHaveLength(1);
    expect(b.made).toHaveLength(0);
    expect(tabB.w.status).toBe("other-tab");
    tabA.w.setVisible(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.last().aborted).toBe(true);
    expect(b.made).toHaveLength(1);
    expect(tabB.w.status).toBe("listening");
    // A hidden tab that's waiting gives up its place in line.
    tabB.w.destroy();
    await vi.advanceTimersByTimeAsync(0);
    tabA.w.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.made).toHaveLength(2);
  });
});

describe("across tabs (Codex review)", () => {
  // The in-memory lock from above, shared by the "tabs" in one test.
  function memoryLock(): TabLock {
    let holder: object | null = null;
    const queue: Array<() => void> = [];
    return (signal) =>
      new Promise((resolve, reject) => {
        const me = {};
        const grant = () => {
          holder = me;
          resolve(() => {
            if (holder !== me) return;
            holder = null;
            queue.shift()?.();
          });
        };
        if (!holder) return grant();
        queue.push(grant);
        signal.addEventListener("abort", () => {
          const i = queue.indexOf(grant);
          if (i >= 0) queue.splice(i, 1);
          reject(new Error("aborted"));
        });
      });
  }

  it("switching off in one tab doesn't hand listening to a waiting tab", async () => {
    let saved = true; // the owner's saved switch (localStorage), shared by both tabs
    const lock = memoryLock();
    const a = fakeApi();
    const b = fakeApi();
    const tabA = new WakeListener({
      Recognition: a.Fake,
      lock,
      allowed: () => saved,
      onQuestion: () => {},
    });
    const tabB = new WakeListener({
      Recognition: b.Fake,
      lock,
      allowed: () => saved,
      onQuestion: () => {},
    });
    await on(tabA);
    await on(tabB);
    expect(a.made).toHaveLength(1);
    expect(b.made).toHaveLength(0);
    // Tab A's switch: saved off, then A stops. B gets the lock before its storage event arrives.
    saved = false;
    tabA.disable();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.made).toHaveLength(0);
    // A hidden tab that's shown again doesn't start either.
    tabB.setVisible(false);
    tabB.setVisible(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.made).toHaveLength(0);
  });

  it("a pending restart checks the saved switch again", async () => {
    let saved = true;
    const api = fakeApi();
    const w = new WakeListener({
      Recognition: api.Fake,
      allowed: () => saved,
      onQuestion: () => {},
    });
    await on(w);
    api.last().onend!();
    saved = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.made).toHaveLength(1);
  });

  it("holds off while another tab plays Jarvis's voice", async () => {
    vi.useRealTimers();
    const tick = () => new Promise((r) => setTimeout(r, 20));
    const heard: boolean[] = [];
    const listening = crossTabSpeaking(
      (on) => heard.push(on),
      "test-speaking-1",
    );
    const talking = crossTabSpeaking(() => {}, "test-speaking-1");
    talking.announce(true);
    talking.announce(true); // said once
    await tick();
    expect(heard).toEqual([true]);
    talking.announce(false);
    await tick();
    expect(heard).toEqual([true, false]);
    // A tab opened mid-answer asks, and the talking tab answers.
    talking.announce(true);
    await tick();
    const late: boolean[] = [];
    const opened = crossTabSpeaking((on) => late.push(on), "test-speaking-1");
    await tick();
    expect(late).toEqual([true]);
    // Closing the talking tab clears the hold everywhere.
    talking.close();
    await tick();
    expect(heard).toEqual([true, false, true, false]);
    expect(late).toEqual([true, false]);
    listening.close();
    opened.close();
  });

  it("reads the session check: only this owner, signed in now, counts as in", async () => {
    const res = (
      status: number,
      body: unknown = {},
      type = "basic",
      redirected = false,
    ) => ({
      type,
      redirected,
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
    });
    expect(
      await sessionVerdict(res(200, { id: "owner-1", owner: true }), "owner-1"),
    ).toBe("in");
    expect(
      await sessionVerdict(res(0, null, "opaqueredirect"), "owner-1"),
    ).toBe("out"); // sent to /login
    expect(await sessionVerdict(res(200, {}, "basic", true), "owner-1")).toBe(
      "out",
    );
    expect(await sessionVerdict(res(401), "owner-1")).toBe("out");
    // Someone else signed in since this tab loaded, or the owner lost the owner role.
    expect(
      await sessionVerdict(
        res(200, { id: "staff-2", owner: false }),
        "owner-1",
      ),
    ).toBe("out");
    expect(
      await sessionVerdict(res(200, { id: "owner-3", owner: true }), "owner-1"),
    ).toBe("out");
    expect(
      await sessionVerdict(
        res(200, { id: "owner-1", owner: false }),
        "owner-1",
      ),
    ).toBe("out");
    // Couldn't tell: never turns Hey Jarvis off.
    expect(await sessionVerdict(res(503), "owner-1")).toBe("unknown");
    expect(await sessionVerdict(res(500), "owner-1")).toBe("unknown");
    expect(await sessionVerdict(res(200, "not json"), "owner-1")).toBe(
      "unknown",
    );
    expect(
      await sessionVerdict(
        { ...res(200), json: async () => Promise.reject(new Error("bad")) },
        "owner-1",
      ),
    ).toBe("unknown");
  });

  it("while the session is being checked it doesn't listen and gives up the tab lock", async () => {
    const lock = memoryLock();
    const a = fakeApi();
    const b = fakeApi();
    const tabA = new WakeListener({
      Recognition: a.Fake,
      lock,
      onQuestion: () => {},
    });
    const tabB = new WakeListener({
      Recognition: b.Fake,
      lock,
      onQuestion: () => {},
    });
    await on(tabA);
    await on(tabB);
    expect(a.made).toHaveLength(1);
    tabA.setVerified(false); // a check that never answers
    await vi.advanceTimersByTimeAsync(0);
    expect(a.last().aborted).toBe(true);
    expect(tabA.status).toBe("paused");
    expect(b.made).toHaveLength(1); // the other tab isn't stuck behind it
    // Off and on again in tab A while unverified: still doesn't start.
    tabA.disable();
    await on(tabA);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(a.made).toHaveLength(1);
    tabB.destroy();
    tabA.setVerified(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.made).toHaveLength(2);
  });
});
