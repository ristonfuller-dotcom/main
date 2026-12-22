// One Jarvis voice at a time: whoever takes the floor stops the last one, here and in other tabs.
import { beforeEach, describe, expect, it, vi } from "vitest";

class Channel {
  static all: Channel[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor() {
    Channel.all.push(this);
  }
  postMessage(data: unknown) {
    for (const c of Channel.all) if (c !== this) c.onmessage?.({ data });
  }
}

/** A fresh copy of the module, as another tab of the same browser would have. */
async function tab() {
  vi.resetModules();
  return import("@/components/jarvis-floor");
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T19:00:00Z") });
  Channel.all = [];
  const saved = new Map<string, string>();
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("window", {
    BroadcastChannel: Channel,
    addEventListener: () => {},
    setInterval: (f: () => void, ms: number) => setInterval(f, ms),
    clearInterval: (id: number) => clearInterval(id),
    localStorage: {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
      removeItem: (k: string) => void saved.delete(k),
    },
  });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

describe("one Jarvis voice at a time", () => {
  it("a new voice stops the last one, which sees the floor as taken", async () => {
    const { takeFloor, floorTaken } = await tab();
    let seen: boolean | null = null;
    const first = takeFloor(() => (seen = floorTaken()));
    const second = takeFloor(() => {});
    expect(seen).toBe(true);
    first(); // the stopped one can't free the new one's floor
    expect(floorTaken()).toBe(true);
    second();
    expect(floorTaken()).toBe(false);
  });

  it("another tab waits its turn, and stops this one if it does start", async () => {
    const a = await tab();
    const b = await tab();
    const stopped = vi.fn();
    const done = a.takeFloor(stopped);
    vi.advanceTimersByTime(60_000); // a long greeting keeps the floor
    expect(b.floorTaken()).toBe(true);
    const bDone = b.takeFloor(() => {});
    expect(stopped).toHaveBeenCalledOnce();
    expect(a.floorTaken()).toBe(true);
    done();
    vi.advanceTimersByTime(3000);
    expect(a.floorTaken()).toBe(true);
    bDone();
    expect(a.floorTaken()).toBe(false);
  });

  it("a tab that vanished mid-sentence doesn't silence Jarvis for long", async () => {
    window.localStorage.setItem("jm_jarvis_floor", `gone:${Date.now()}`);
    const { floorTaken } = await tab();
    expect(floorTaken()).toBe(true);
    vi.advanceTimersByTime(6000);
    expect(floorTaken()).toBe(false);
  });
});
