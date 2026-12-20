import { describe, expect, it } from "vitest";
import { ScreenTimer } from "@/lib/screen-time";

describe("on-screen time", () => {
  it("keeps the time just spent looking when the tab is hidden", () => {
    let t = 0;
    const timer = new ScreenTimer(true, () => t);
    t = 45_000;
    timer.setShown(false); // switched tabs after 45 seconds
    expect(timer.take()).toBe(45);
    t = 300_000; // hidden for a while: nothing counts
    expect(timer.take()).toBe(0);
    timer.setShown(true);
    t = 310_000;
    expect(timer.take()).toBe(10);
  });

  it("hands out each second once, carrying parts of a second over", () => {
    let t = 0;
    const timer = new ScreenTimer(true, () => t);
    t = 1_500;
    expect(timer.take()).toBe(1);
    expect(timer.take()).toBe(0);
    t = 2_000;
    expect(timer.take()).toBe(1);
  });

  it("doesn't count a night asleep with the page open", () => {
    let t = 0;
    const timer = new ScreenTimer(true, () => t);
    t = 8 * 3600_000;
    expect(timer.take(60)).toBe(60);
    t += 30_000;
    expect(timer.take(60)).toBe(30);
  });

  it("counts nothing for a page opened in the background until it's shown", () => {
    let t = 0;
    const timer = new ScreenTimer(false, () => t);
    t = 60_000;
    expect(timer.take()).toBe(0);
  });
});
