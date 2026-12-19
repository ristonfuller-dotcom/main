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
