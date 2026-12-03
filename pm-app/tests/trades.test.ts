import { describe, expect, it } from "vitest";
import { TRADES, checklistFor, levelBids, tradeMatches } from "@/lib/trades";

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

describe("scope checklist", () => {
  it("starts with the common items and adds the trade's own", () => {
    const l = checklistFor("Plumbing & Heating");
    expect(l[0]).toBe("Permits and inspections for this trade");
    expect(l).toContain("Water heaters");
    expect(checklistFor("Something odd")).toHaveLength(5);
  });
  it("adds separately priced items to the base and lists what's left out", () => {
    const items = [
      { id: "a", label: "Permits", is_alternate: false },
      { id: "b", label: "Cleanup", is_alternate: false },
      { id: "c", label: "2x6 walls", is_alternate: true },
    ];
    const bids = [{ id: "x", amount: 100000 }, { id: "y", amount: 95000 }];
    const answers = [
      { bid_id: "x", item_id: "a", answer: "in" as const, amount: null, note: null },
      { bid_id: "x", item_id: "b", answer: "in" as const, amount: null, note: null },
      { bid_id: "x", item_id: "c", answer: "price" as const, amount: 9000, note: null },
      { bid_id: "y", item_id: "a", answer: "price" as const, amount: 6000, note: null },
      { bid_id: "y", item_id: "b", answer: "out" as const, amount: null, note: null },
    ];
    const [x, y] = levelBids(items, bids, answers);
    expect(x).toEqual({ bidId: "x", base: 100000, extra: 0, total: 100000, out: [], unanswered: [] });
    expect(y).toEqual({ bidId: "y", base: 95000, extra: 6000, total: 101000, out: ["Cleanup"], unanswered: [] });
  });
});
