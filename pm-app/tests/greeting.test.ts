import { describe, expect, it } from "vitest";
import { alaskaDay, alaskaHour, greetingLine, isMorning, mrName, soundFor } from "@/lib/greeting";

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

  it("falls back to the default sound", () => {
    expect(soundFor("bogus")).toBe("deep-space");
    expect(soundFor("awakening")).toBe("awakening");
  });
});
