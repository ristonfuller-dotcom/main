import { describe, expect, it } from "vitest";
import { workDays } from "@/lib/form";

const fd = (v: string) => {
  const f = new FormData();
  f.set("work_days", v);
  return f;
};

describe("how long (days) on a bid", () => {
  it("is optional", () => {
    expect(workDays(fd(""))).toBeNull();
    expect(workDays(new FormData())).toBeNull();
  });
  it("takes a whole number of days", () => {
    expect(workDays(fd("10"))).toBe(10);
    expect(workDays(fd(" 12 days "))).toBe(12);
    expect(workDays(fd("1 day"))).toBe(1);
  });
  it("turns away anything else in plain words", () => {
    for (const bad of ["0", "-3", "2.5", "two weeks", "1000"]) {
      expect(() => workDays(fd(bad))).toThrow(/whole number of days/);
    }
  });
});
