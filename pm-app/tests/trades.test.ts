import { describe, expect, it } from "vitest";
import { TRADES, tradeMatches } from "@/lib/trades";

describe("tradeMatches", () => {
  it("matches a sub's trade to a package loosely", () => {
    expect(tradeMatches("Drywall", "Drywall")).toBe(true);
    expect(tradeMatches("drywall & paint", "Drywall")).toBe(true);
    expect(tradeMatches("Plumbing", "plumbing")).toBe(true);
    expect(tradeMatches("Electrical", "Plumbing")).toBe(false);
    expect(tradeMatches(null, "Drywall")).toBe(false);
    expect(tradeMatches("Roofing", "")).toBe(false);
  });
  it("has one template per trade", () => {
    expect(new Set(TRADES.map((t) => t.trade)).size).toBe(TRADES.length);
  });
});
