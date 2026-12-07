import { describe, expect, it } from "vitest";
import { safePath } from "@/lib/form";
import { localDate, todayLocal } from "@/lib/format";

describe("safePath", () => {
  it("keeps our own pages", () => {
    expect(safePath("/sub/contracts/1?x=1#w")).toBe("/sub/contracts/1?x=1#w");
    expect(safePath("/")).toBe("/");
  });
  it("blocks addresses that leave the site", () => {
    for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "evil.com", "/ok\\..", "", null, undefined, 5]) {
      expect(safePath(bad, "/home")).toBe("/home");
    }
  });
});

describe("dates in Alaska time", () => {
  it("uses the Alaska calendar day, not the UTC one", () => {
    // 2 AM UTC on Dec 7 is still Dec 6 in Anchorage.
    expect(localDate("2026-12-07T02:00:00Z")).toBe("2026-12-06");
    expect(localDate("2026-12-07T10:00:00Z")).toBe("2026-12-07");
  });
  it("counts days forward and back from today", () => {
    const t = todayLocal();
    expect(t).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const diff = (Date.parse(todayLocal(30)) - Date.parse(t)) / 86400000;
    expect(diff).toBe(30);
    expect((Date.parse(t) - Date.parse(todayLocal(-1))) / 86400000).toBe(1);
  });
});
