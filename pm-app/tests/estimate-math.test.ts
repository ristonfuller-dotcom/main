import { describe, expect, it } from "vitest";
import { estimateTotals, lineCost, linePrice, priceTotals, round2, toNumber } from "@/lib/estimate-math";

const line = (over: Partial<Parameters<typeof estimateTotals>[0][number]> = {}) => ({
  quantity: 1,
  unit_cost: 100,
  markup_pct: 20,
  taxable: false,
  is_optional: false,
  is_selected: true,
  ...over,
});

describe("round2", () => {
  it("rounds half away from zero like Postgres", () => {
    expect(round2(0.285)).toBe(0.29);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.675)).toBe(2.68);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(10)).toBe(10);
  });
});

describe("line math", () => {
  it("prices cost plus markup", () => {
    expect(lineCost({ quantity: 3, unit_cost: 19 })).toBe(57);
    expect(linePrice({ quantity: 3, unit_cost: 19, markup_pct: 20 })).toBe(68.4);
  });
  it("handles fractional quantities and odd cents", () => {
    expect(lineCost({ quantity: 12.5, unit_cost: 3.33 })).toBe(41.63);
    expect(linePrice({ quantity: 12.5, unit_cost: 3.33, markup_pct: 15 })).toBe(47.87);
  });
  it("allows zero and negative markup", () => {
    expect(linePrice({ quantity: 2, unit_cost: 50, markup_pct: 0 })).toBe(100);
    expect(linePrice({ quantity: 2, unit_cost: 50, markup_pct: -10 })).toBe(90);
  });
});

describe("estimate totals", () => {
  it("sums included lines and taxes only taxable ones", () => {
    const t = estimateTotals(
      [line(), line({ unit_cost: 50, taxable: true }), line({ unit_cost: 1000, is_optional: true, is_selected: false })],
      0.05,
    );
    expect(t.cost).toBe(150);
    expect(t.subtotal).toBe(180);
    expect(t.tax).toBe(3);
    expect(t.total).toBe(183);
    expect(t.profit).toBe(30);
    expect(t.marginPct).toBe(16.67);
  });
  it("counts selected options", () => {
    const t = estimateTotals([line(), line({ is_optional: true, is_selected: true })], 0);
    expect(t.subtotal).toBe(240);
  });
  it("is zero for an empty estimate", () => {
    expect(estimateTotals([], 0.05)).toEqual({ cost: 0, subtotal: 0, tax: 0, total: 0, profit: 0, marginPct: 0 });
  });
  it("priceTotals agrees with estimateTotals", () => {
    const lines = [line({ quantity: 7, unit_cost: 12.37, markup_pct: 18, taxable: true }), line({ quantity: 0.5 })];
    const a = estimateTotals(lines, 0.0725);
    const b = priceTotals(lines.map((l) => ({ ...l, price: linePrice(l) })), 0.0725);
    expect(b).toEqual({ subtotal: a.subtotal, tax: a.tax, total: a.total });
  });
});

describe("toNumber", () => {
  it("reads what people type", () => {
    expect(toNumber("$1,250.50")).toBe(1250.5);
    expect(toNumber("15%")).toBe(15);
    expect(toNumber("")).toBe(0);
    expect(toNumber("abc", 7)).toBe(7);
    expect(toNumber(3)).toBe(3);
  });
});
