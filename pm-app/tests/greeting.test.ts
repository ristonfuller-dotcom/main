import { describe, expect, it } from "vitest";
import { alaskaDay, alaskaHour, greetingLine, isMorning, mrName, openingTimeline, openingVolume, soundFor, volumeAt } from "@/lib/greeting";

describe("Jarvis greeting", () => {
  it("uses the last name, Fuller when blank", () => {
    expect(mrName("Riston Fuller")).toBe("Mr. Fuller");
    expect(mrName("")).toBe("Mr. Fuller");
    expect(mrName(null)).toBe("Mr. Fuller");
    expect(mrName("Riston")).toBe("Mr. Fuller");
  });

  it("only ever says good morning or good night", () => {
    expect(greetingLine("Riston Fuller", "morning")).toBe("Good morning, Mr. Fuller.");
    expect(greetingLine("Riston Fuller", "night")).toBe("Good night, Mr. Fuller.");
    expect(greetingLine(null, "night")).toBe("Good night, Mr. Fuller.");
  });

  it("plays the morning greeting from 4 AM up to noon", () => {
    expect(isMorning(3)).toBe(false);
    expect(isMorning(4)).toBe(true);
    expect(isMorning(11)).toBe(true);
    expect(isMorning(12)).toBe(false);
    expect(isMorning(23)).toBe(false);
    expect(isMorning(0)).toBe(false);
  });

  it("counts the day in Alaska time", () => {
    // 2026-12-19 08:00 UTC is 2026-12-18 11 PM in Anchorage.
    const t = new Date("2026-12-19T08:00:00Z");
    expect(alaskaDay(t)).toBe("2026-12-18");
    expect(alaskaHour(t)).toBe(23);
  });

  it("follows Alaska daylight saving time", () => {
    // Winter (AKST, UTC-9): 13:00 UTC is 4 AM, so the morning greeting is due.
    expect(alaskaHour(new Date("2026-12-19T13:00:00Z"))).toBe(4);
    expect(isMorning(alaskaHour(new Date("2026-12-19T12:59:00Z")))).toBe(false);
    // Summer (AKDT, UTC-8): 12:00 UTC is 4 AM.
    expect(alaskaHour(new Date("2026-07-01T12:00:00Z"))).toBe(4);
    // Clocks spring forward 2026-03-08 at 2 AM: 11:30 UTC is 3:30 AM AKDT.
    expect(alaskaHour(new Date("2026-03-08T11:30:00Z"))).toBe(3);
    expect(alaskaHour(new Date("2026-03-08T12:00:00Z"))).toBe(4);
  });

  it("plays 45 seconds of opening music: 20 loud, a 25-second fade, voice 5 seconds into the fade", () => {
    expect(openingTimeline(254)).toEqual({ length: 45, fadeStart: 20, voiceAt: 25 });
    expect(openingTimeline(45)).toEqual({ length: 45, fadeStart: 20, voiceAt: 25 });
    // A shorter clip plays whole and fades over what it has; voice after 5 seconds or at its end.
    expect(openingTimeline(30)).toEqual({ length: 30, fadeStart: 5, voiceAt: 10 });
    expect(openingTimeline(8)).toEqual({ length: 8, fadeStart: 0, voiceAt: 5 });
    expect(openingTimeline(1)).toEqual({ length: 1, fadeStart: 0, voiceAt: 1 });
    // Unknown length (streamed audio): assume the full 45 seconds.
    expect(openingTimeline(Infinity)).toEqual({ length: 45, fadeStart: 20, voiceAt: 25 });
  });

  it("drops the music to a quarter volume when Jarvis starts talking, then fades it out", () => {
    const pts = openingVolume(254);
    expect(pts).toEqual([
      [0, 1],
      [20, 1],
      [25, 0.8],
      [26, 0.25],
      [45, 0],
    ]);
    expect(volumeAt(pts, 10)).toBe(1); // loud for the first 20 seconds
    expect(volumeAt(pts, 22.5)).toBeCloseTo(0.9); // slow fade
    expect(volumeAt(pts, 26)).toBe(0.25); // quiet under the voice
    expect(volumeAt(pts, 35.5)).toBeCloseTo(0.125);
    expect(volumeAt(pts, 45)).toBe(0);
    expect(volumeAt(pts, 60)).toBe(0);
    // A tiny clip never gets louder on the way out.
    const tiny = openingVolume(1);
    for (let i = 1; i < tiny.length; i++) expect(tiny[i][1]).toBeLessThanOrEqual(tiny[i - 1][1]);
  });

  it("falls back to the default sound", () => {
    expect(soundFor("bogus")).toBe("deep-space");
    expect(soundFor("awakening")).toBe("awakening");
  });
});
