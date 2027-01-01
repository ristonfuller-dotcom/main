import { describe, expect, it } from "vitest";
import { barParts, isOver, jobForecast, projectLine } from "@/lib/forecast";
import { buildBudget, tradePortions } from "@/lib/budget";

const line = (o: Partial<Parameters<typeof projectLine>[0]>) => ({ budget: 0, committed: 0, actual: 0, openOnContracts: null, finished: false, ...o });

describe("projected final cost per line", () => {
  it("not awarded yet: counts the full budget", () => {
    expect(projectLine(line({ budget: 50000 }))).toEqual({ projected: 50000, toCome: 50000, basis: "budget" });
  });
  it("spent past the budget: counts what's spent", () => {
    expect(projectLine(line({ budget: 50000, actual: 61000 })).projected).toBe(61000);
  });
  it("awarded in the app: spent + what's left on the contract, leftover budget is savings", () => {
    const f = projectLine(line({ budget: 100000, committed: 90000, actual: 40000, openOnContracts: 50000 }));
    expect(f).toEqual({ projected: 90000, toCome: 50000, basis: "contract" });
  });
  it("materials billed on top of a contract still count", () => {
    // 100k contract, 50k billed by the sub, 60k of other bills on the line, 50k left on the contract.
    expect(projectLine(line({ budget: 100000, committed: 100000, actual: 110000, openOnContracts: 50000 })).projected).toBe(160000);
  });
  it("committed without a contract (typed in or Yardi): committed, or spent if more", () => {
    expect(projectLine(line({ budget: 100000, committed: 80000, actual: 20000 })).projected).toBe(80000);
    expect(projectLine(line({ budget: 100000, committed: 80000, actual: 85000 })).projected).toBe(85000);
  });
  it("finished line: only what's spent", () => {
    expect(projectLine(line({ budget: 100000, committed: 80000, actual: 70000, openOnContracts: 10000, finished: true }))).toEqual({
      projected: 70000,
      toCome: 0,
      basis: "finished",
    });
  });
  it("no budget at all: what's spent", () => {
    expect(projectLine(line({ actual: 1234.5 }))).toEqual({ projected: 1234.5, toCome: 0, basis: "spent" });
  });
});

describe("job forecast", () => {
  const withF = (label: string, o: Partial<Parameters<typeof projectLine>[0]>) => {
    const l = line(o);
    return { label, ...l, ...projectLine(l) };
  };
  it("adds up lines and names the ones running over", () => {
    const f = jobForecast([
      withF("Framing", { budget: 100000, actual: 40000, openOnContracts: 75000 }), // 115k, 15k over
      withF("Drywall", { budget: 50000 }), // 50k
      withF("Snow removal", { actual: 2000 }), // not in budget
    ]);
    expect(f.projected).toBe(167000);
    expect(f.budget).toBe(150000);
    expect(f.variance).toBe(-17000);
    expect(f.unbudgeted).toBe(2000);
    expect(f.overLines).toEqual([{ label: "Framing", over: 15000 }]);
    expect(isOver(f)).toBe(true);
  });
  it("under budget is not flagged", () => {
    const f = jobForecast([withF("Framing", { budget: 100000, actual: 40000, openOnContracts: 50000 })]);
    expect(f.variance).toBe(10000);
    expect(isOver(f)).toBe(false);
  });
  it("a job with no budget is never flagged", () => {
    expect(isOver(jobForecast([withF("Misc", { actual: 5000 })]))).toBe(false);
  });
});

describe("Today money bar", () => {
  it("under budget: billed, to come, then savings", () => {
    expect(barParts(100, 40, 90)).toEqual({ black: 40, gold: 50, red: 0, under: 10 });
  });
  it("over budget: the bar spans the projected cost and the over part is red", () => {
    const p = barParts(100, 40, 125);
    expect(p).toEqual({ black: 32, gold: 48, red: 20, under: 0 });
  });
  it("already spent past the budget", () => {
    expect(barParts(100, 120, 130)).toEqual({ black: 76.9, gold: 0, red: 23.1, under: 0 });
  });
});

describe("buildBudget", () => {
  it("works out what's left on contracts from approved and paid sub invoices", () => {
    const b = buildBudget({
      lines: [
        { id: "L1", name: "Framing", category: "Framing", sort: 1, budgeted_cost: 100000, committed_cost: 90000, source: "bid", finished: false },
        { id: "L2", name: "Paint", category: "Paint", sort: 2, budgeted_cost: 20000, committed_cost: 0, source: "manual", finished: false },
      ],
      costs: [
        { budget_line_id: "L1", category: "Framing", amount: 30000 },
        { budget_line_id: null, category: "paint", amount: 5000 },
        { budget_line_id: null, category: "Temp heat & fuel", amount: 1000 },
      ],
      drawLines: [],
      contracts: [{ id: "C1", budget_line_id: "L1", amount: 90000 }],
      billedInvoices: [{ subcontract_id: "C1", amount: 30000 }],
      jobDone: false,
    });
    const framing = b.rows.find((r) => r.id === "L1")!;
    expect(framing.openOnContracts).toBe(60000);
    expect(framing.projected).toBe(90000);
    expect(b.rows.find((r) => r.id === "L2")!.projected).toBe(20000);
    expect(b.totals.projected).toBe(111000);
    expect(b.forecast.variance).toBe(9000);
    expect(b.forecast.unbudgeted).toBe(1000);
  });
  it("counts a bill split by trade under each trade, without moving it off the contract's budget line", () => {
    const b = buildBudget({
      lines: [{ id: "L1", name: "Plumbing", category: "Plumbing", sort: 1, budgeted_cost: 41550, committed_cost: 41550, source: "bid", finished: false }],
      costs: [
        { id: "a", budget_line_id: "L1", category: "Plumbing", amount: 15000 },
        { id: "b", budget_line_id: "L1", category: "Plumbing", amount: 1500 },
        { id: "c", budget_line_id: "L1", category: "Mechanical", amount: 500 },
        // Filed on this line by hand, not split: stays the line's.
        { id: "d", budget_line_id: "L1", category: "Fixtures", amount: 200 },
      ],
      drawLines: [],
      contracts: [{ id: "C1", budget_line_id: "L1", amount: 41550 }],
      billedInvoices: [
        { subcontract_id: "C1", amount: 15000, split: null },
        { subcontract_id: "C1", amount: 2000, split: [{ cost_entry_id: "b" }, { cost_entry_id: "c" }] },
      ],
      jobDone: false,
    });
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0].actual).toBe(17200);
    expect(tradePortions(b.rows[0], 17200)).toEqual([
      { label: "Plumbing", type: "hard", amount: 16700 },
      { label: "Mechanical", type: "hard", amount: 500 },
    ]);
    // Counting the budget for a job still building: the rest of it stays Plumbing.
    expect(tradePortions(b.rows[0], 41550)).toEqual([
      { label: "Plumbing", type: "hard", amount: 41050 },
      { label: "Mechanical", type: "hard", amount: 500 },
    ]);
  });
  it("a done job projects only what was spent", () => {
    const b = buildBudget({
      lines: [{ id: "L1", name: "Framing", category: "Framing", sort: 1, budgeted_cost: 100000, committed_cost: 0, source: "manual", finished: false }],
      costs: [{ budget_line_id: "L1", category: "Framing", amount: 70000 }],
      drawLines: [],
      contracts: [],
      billedInvoices: [],
      jobDone: true,
    });
    expect(b.totals.projected).toBe(70000);
    expect(b.forecast.variance).toBe(30000);
  });
});

describe("contracts with no budget line", () => {
  it("still count what's left to bill", () => {
    const b = buildBudget({
      lines: [],
      costs: [{ budget_line_id: null, category: null, amount: 4000 }],
      drawLines: [],
      contracts: [{ id: "C9", budget_line_id: null, amount: 10000 }],
      billedInvoices: [{ subcontract_id: "C9", amount: 4000 }],
      jobDone: false,
    });
    expect(b.totals.projected).toBe(10000);
    expect(b.rows.find((r) => r.label === "Sub contracts with no budget line")!.toCome).toBe(6000);
    expect(b.forecast.unbudgeted).toBe(4000);
  });
});
