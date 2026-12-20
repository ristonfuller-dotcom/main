import { describe, expect, it } from "vitest";
import { duration, isOnNow, pageName, visitLength } from "@/lib/activity";

describe("sign-in activity wording", () => {
  it("says how long in plain words", () => {
    expect(duration(0)).toBe("0 sec");
    expect(duration(45)).toBe("45 sec");
    expect(duration(60)).toBe("1 min");
    expect(duration(12 * 60 + 20)).toBe("12 min");
    expect(duration(3600)).toBe("1 hr");
    expect(duration(3900)).toBe("1 hr 5 min");
  });

  it("counts someone as on now for two minutes after their last check-in", () => {
    const now = new Date("2026-12-19T20:00:00Z");
    expect(isOnNow("2026-12-19T19:58:30Z", now)).toBe(true);
    expect(isOnNow("2026-12-19T19:57:59Z", now)).toBe(false);
  });

  it("gives a visit at least a minute once it has begun", () => {
    expect(visitLength({ started_at: "2026-12-19T20:00:00Z", last_seen_at: "2026-12-19T20:00:00Z" })).toBe(60);
    expect(visitLength({ started_at: "2026-12-19T20:00:00Z", last_seen_at: "2026-12-19T20:25:00Z" })).toBe(1500);
  });

  it("names a page by its title without the app name, or by its address", () => {
    expect(pageName({ title: "Bids · Job Manager", path: "/sub/bids" })).toBe("Bids");
    expect(pageName({ title: null, path: "/sub/money" })).toBe("/sub/money");
    expect(pageName({ title: "  ", path: "/sub" })).toBe("/sub");
  });
});
