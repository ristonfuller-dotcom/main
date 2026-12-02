import { describe, expect, it } from "vitest";
import { suggestBid, type PastJob } from "@/lib/bid-helper";

const job = (id: string, sf: number, cats: Record<string, number>, units: number | null = null): PastJob => ({
  id,
  name: id,
  squareFeet: sf,
  units,
  projectType: null,
  basis: "actual",
  byCategory: new Map(Object.entries(cats)),
});

describe("suggestBid", () => {
  it("averages $/sf per category and scales to the new job", () => {
    const r = suggestBid([job("a", 1000, { Framing: 20000, Roofing: 8000 }), job("b", 2000, { Framing: 60000 })], {
      squareFeet: 1500,
    });
    const framing = r.categories.find((c) => c.category === "Framing")!;
    expect(framing.avg).toBe(25); // (20 + 30) / 2
    expect([framing.min, framing.max]).toEqual([20, 30]);
    expect(framing.suggested).toBe(37500);
    const roofing = r.categories.find((c) => c.category === "Roofing")!;
    expect(roofing.jobsWithIt).toBe(1);
    expect(roofing.suggested).toBe(12000); // a missing category isn't averaged as zero
    expect(r.total).toBe(49500);
    expect(r.avgPerSf).toBe(33);
  });

  it("adds a price increase, per-unit numbers, and leaves out uncategorized costs", () => {
    const r = suggestBid([job("a", 1000, { Framing: 10000, Uncategorized: 5000 }, 4)], { squareFeet: 1000, units: 2, escalationPct: 10 });
    expect(r.total).toBe(11000);
    expect(r.perUnit).toBe(5500);
    expect(r.jobs[0]).toMatchObject({ total: 10000, perSf: 10, perUnit: 2500 });
  });

  it("ignores jobs without square feet", () => {
    expect(suggestBid([job("a", 0, { Framing: 1 })], { squareFeet: 100 }).categories).toHaveLength(0);
  });
});
