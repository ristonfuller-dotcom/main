import { describe, expect, it } from "vitest";
import { alaskaDay, alaskaHour, greetingLine, mrName } from "@/lib/greeting";

describe("Jarvis greeting", () => {
  it("uses the last name, Fuller when blank", () => {
    expect(mrName("Riston Fuller")).toBe("Mr. Fuller");
    expect(mrName("")).toBe("Mr. Fuller");
    expect(mrName(null)).toBe("Mr. Fuller");
    expect(mrName("Riston")).toBe("Mr. Fuller");
  });
  it("matches the time of day", () => {
    expect(greetingLine("Riston Fuller", 6)).toBe("Good morning, Mr. Fuller.");
    expect(greetingLine("Riston Fuller", 13)).toBe("Good afternoon, Mr. Fuller.");
    expect(greetingLine("Riston Fuller", 20)).toBe("Good evening, Mr. Fuller.");
  });
  it("counts the day in Alaska time", () => {
    // 2026-12-19 08:00 UTC is 2026-12-18 11 PM in Anchorage.
    const t = new Date("2026-12-19T08:00:00Z");
    expect(alaskaDay(t)).toBe("2026-12-18");
    expect(alaskaHour(t)).toBe(23);
  });
});

import { greetingScript, soundFor } from "@/lib/greeting";
describe("Jarvis script", () => {
  it("reads out real counts", () => {
    expect(greetingScript("Riston Fuller", 7, { bills: 3, waitingDue: 1 })).toEqual([
      "Good morning, Mr. Fuller.",
      "Welcome back. All systems are online.",
      "3 sub bills are waiting for your approval, and one item on your waiting list is due or late.",
      "Today's list is up. Shall we begin?",
    ]);
  });
  it("says when nothing needs attention", () => {
    expect(greetingScript(null, 14, { bills: 0, waitingDue: 0 })[2]).toBe("Nothing needs your attention yet. The jobs are quiet.");
  });
  it("falls back to the default sound", () => {
    expect(soundFor("bogus")).toBe("deep-space");
    expect(soundFor("awakening")).toBe("awakening");
  });
});
