// Jarvis keeps talking after a page change: one carried answer at a time, Stop ends it,
// and an answer that already stopped is never carried.
import { describe, expect, it } from "vitest";
import {
  carriedNow,
  carryOn,
  onCarry,
  stopCarried,
} from "@/components/jarvis-carry";

class FakeAudio extends EventTarget {
  paused = false;
  ended = false;
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  end() {
    this.ended = true;
    this.dispatchEvent(new Event("ended"));
  }
}
const audio = () => new FakeAudio() as unknown as HTMLAudioElement & FakeAudio;

describe("jarvis carry-over", () => {
  it("carries a playing answer, tells the bar, and clears when it ends", () => {
    const seen: Array<unknown> = [];
    const off = onCarry((el) => seen.push(el));
    const a = audio();
    carryOn(a);
    expect(carriedNow()).toBe(a);
    a.end();
    expect(carriedNow()).toBeNull();
    expect(seen).toEqual([a, null]);
    off();
  });

  it("never carries an answer that already stopped", () => {
    const a = audio();
    a.paused = true;
    carryOn(a);
    carryOn(null);
    expect(carriedNow()).toBeNull();
  });

  it("only one voice: a second carry stops the first, and Stop ends it", () => {
    const a = audio();
    const b = audio();
    carryOn(a);
    carryOn(b);
    expect(a.paused).toBe(true);
    expect(carriedNow()).toBe(b);
    stopCarried();
    expect(b.paused).toBe(true);
    expect(carriedNow()).toBeNull();
  });
});
