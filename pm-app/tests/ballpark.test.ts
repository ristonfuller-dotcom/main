import { describe, expect, it } from "vitest";
import { summarizeJob, type HistoryJob } from "@/lib/cost-history";
import { roughDollars } from "@/lib/format";
import { ballpark, canPrice, closestJobs, countertopSf, countertopSpend, quotedCountertops, type CounterQuote, factsForJob, fixtures, readFacts, scaleFor, TRADE_DRIVERS, type Facts } from "@/lib/ballpark";

const job = (o: Partial<HistoryJob> = {}) =>
  summarizeJob({
    id: "a",
    name: "Example Fourplexes",
    status: "done",
    buildingType: "4-plex",
    squareFeet: 16000,
    units: 16,
    rows: [
      { label: "Foundation", amount: 80000 },
      { label: "Plumbing", amount: 160000 },
      { label: "Well & Septic", amount: 40000 },
      { label: "Drywall", amount: 160000 },
      { label: "Dumpsters & Cleanup", amount: 16000 },
      { label: "Loan Interest", amount: 32000 },
      { label: "Land & Closing", amount: 150000 },
    ],
    ...o,
  });
const pastFacts: Facts = { building_type: "Multifamily", square_feet: 16000, units: 16, buildings: 4, style: "2-story", bedrooms: 2, baths_full: 1, counter_lf: 12 };
const house: Facts = { building_type: "Residential (single family)", square_feet: 2000, style: "Ranch (1 story)", bedrooms: 3, baths_full: 2, baths_master: 1, counter_lf: 24, island: "Yes" };

describe("questionnaire answers", () => {
  const read = (o: Record<string, string>) => readFacts((k) => o[k]);
  it("reads numbers with commas and drops choices that aren't on the list", () => {
    expect(read({ square_feet: "2,400", island: "Maybe", baths_half: "0" })).toEqual({ facts: { square_feet: 2400, baths_half: 0 }, problems: [] });
  });
  it("takes a foundation that is part crawlspace, part slab", () => {
    expect(read({ square_feet: "1000", foundation: "Crawlspace and slab" }).facts.foundation).toBe("Crawlspace and slab");
  });
  it("needs only square feet", () => {
    expect(read({}).problems).toEqual(["Total square feet is needed."]);
    expect(read({ square_feet: "0" }).problems).toHaveLength(1);
  });
  it("says which answer isn't a number instead of guessing", () => {
    for (const bad of ["two", "-1", "1e9", "2-3", "."]) expect(read({ square_feet: "1000", bedrooms: bad }).problems).toEqual(["Bedrooms needs a number."]);
  });
  it("catches more master baths than full baths", () => {
    expect(read({ square_feet: "1000", baths_full: "1", baths_master: "2" }).problems).toHaveLength(1);
  });
  it("takes a job's type, size and units from the job", () => {
    expect(factsForJob({ square_feet: 5, units: 9, bedrooms: 2 }, { project_type: "4-plex", square_feet: "16000", units: null })).toEqual({
      building_type: "Multifamily",
      square_feet: 16000,
      bedrooms: 2,
    });
  });
});

describe("rough dollars", () => {
  it("shows three figures", () => {
    expect([358353, 1030.4, 33, 0, 2946427].map(roughDollars)).toEqual(["$358,000", "$1,030", "$33", "$0", "$2,950,000"]);
  });
});

describe("measures", () => {
  it("turns linear feet and an island into countertop square feet", () => {
    expect(countertopSf({ counter_lf: 24 })).toBe(51);
    expect(countertopSf({ counter_lf: 24, island: "Yes" })).toBe(69);
    expect(countertopSf({ counter_lf: 24, island: "Yes", island_length: 8, island_width: 4 })).toBe(83);
    expect(countertopSf({ counter_lf: 24, island: "No", island_length: 8 })).toBe(51);
    expect(countertopSf({})).toBeNull();
  });
  it("counts a master bath for more fixtures than a full bath", () => {
    expect(fixtures({ baths_full: 1 })).toBe(5);
    expect(fixtures({ baths_full: 2, baths_master: 1, baths_half: 1 })).toBe(12);
  });
});

describe("scaling a trade", () => {
  it("every trade's shares add up to 1", () => {
    for (const [t, d] of Object.entries(TRADE_DRIVERS)) expect(Object.values(d).reduce((a, b) => a + b, 0), t).toBe(1);
  });
  it("a ranch needs twice the foundation of a 2-story the same size", () => {
    const at = (style: string) => scaleFor("Concrete and foundation", pastFacts, { square_feet: 2000, style }).factor;
    expect(at("Ranch (1 story)")).toBe(0.25);
    expect(at("2-story")).toBe(0.125);
  });
  it("plumbing follows bathrooms across all the homes", () => {
    // Half by size (1/8), half by fixtures (10 here, 5 x 16 there).
    expect(scaleFor("Plumbing", pastFacts, house).factor).toBeCloseTo(0.5 / 8 + 0.5 * (10 / 80));
  });
  it("falls back to square feet when either building's answer is missing", () => {
    expect(scaleFor("Plumbing", { square_feet: 16000 }, house)).toEqual({ factor: 0.125, missing: ["fixtures"] });
    // A multifamily job with bedrooms but no unit count can't be totalled.
    expect(scaleFor("Doors and hardware", { ...pastFacts, units: "" as never }, house).missing).toEqual(["bedrooms"]);
  });
  it("lot size compares acres with square feet", () => {
    const f = scaleFor("Landscaping", { ...pastFacts, lot_size: 2 }, { ...house, lot_size: 43560, lot_unit: "Square feet" });
    expect(f).toEqual({ factor: 0.5 * 0.25 + 0.5 * 0.5, missing: [] });
  });
});

describe("ballpark", () => {
  it("adds up construction, keeps loan costs apart and never counts land", () => {
    const r = ballpark({ building_type: "Residential (single family)", square_feet: 2000 }, [{ job: job(), facts: { square_feet: 16000, building_type: "Multifamily" } }]);
    // Everything by square feet (1/8) but half the well and septic, which doesn't shrink.
    expect(r.construction).toBe(10000 + 20000 + (20000 + 2500) + 20000 + 2000);
    expect(r.loanAndInsurance).toBe(4000);
    expect(r.askPast[0].questions).toEqual(expect.arrayContaining(["Ranch or 2-story", "Full bathrooms", "Bedrooms"]));
    expect(r.askHere).toEqual(expect.arrayContaining(["Ranch or 2-story", "Full bathrooms", "Bedrooms"]));
  });
  it("asks nothing once both are answered", () => {
    const r = ballpark(house, [{ job: job(), facts: pastFacts }]);
    expect(r.askPast).toEqual([]);
    expect(r.askHere).toEqual([]);
    expect(r.trades.every((t) => !t.fellBack)).toBe(true);
  });
  it("averages whole jobs, so trades named differently aren't counted twice", () => {
    const facts = { square_feet: 1000 };
    const a = job({ squareFeet: 1000, rows: [{ label: "Framing & Siding", amount: 30000 }] });
    const b = job({ id: "b", squareFeet: 1000, rows: [{ label: "Framing", amount: 30000 }, { label: "Siding", amount: 10000 }] });
    const r = ballpark({ square_feet: 1000 }, [{ job: a, facts }, { job: b, facts }]);
    expect([r.construction, r.low, r.high]).toEqual([35000, 30000, 40000]);
  });
  it("applies the price increase", () => {
    const past = [{ job: job(), facts: pastFacts }];
    expect(ballpark(house, past, 10).construction).toBeCloseTo(ballpark(house, past).construction * 1.1, 0);
  });
  it("leaves out well and septic on city water and sewer, and says so", () => {
    const r = ballpark({ ...house, water: "City or community", sewer: "City or community" }, [{ job: job(), facts: pastFacts }]);
    expect(r.trades.map((t) => t.trade)).not.toContain("Well and septic");
    expect(r.leftOut.map((l) => l.trade)).toEqual(["Well and septic"]);
  });
  it("warns about what past jobs can't price", () => {
    const r = ballpark({ ...house, foundation: "Full basement", garage_stalls: 2, driveway: "Paved" }, [{ job: job(), facts: { ...pastFacts, foundation: "Slab", garage_stalls: 0 } }]);
    const all = r.cautions.join("\n");
    expect(all).toMatch(/8 times bigger/);
    expect(all).toMatch(/full basement here, slab on Example/);
    expect(all).toMatch(/garage is not priced/);
    expect(all).toMatch(/no paving cost/);
  });
  it("is zero, not broken, with no past jobs", () => {
    expect(ballpark(house, [])).toMatchObject({ construction: 0, low: 0, high: 0, perSf: 0, cautions: [] });
  });
});

describe("countertop quote", () => {
  // Made-up numbers: $50 a sq ft and $100 a sink.
  const quote: CounterQuote = { supplier: "Example Stone", quotedOn: "2026-01-15", material: "Quartz", kitchenPrice: 2500, kitchenSf: 50, sinkPrice: 100 };
  const withTops = job({ rows: [{ label: "Cabinets & Countertops", amount: 80000 }, { label: "Drywall", amount: 160000 }] });
  const past = [{ job: withTops, facts: pastFacts, countertops: 30000 }];

  it("prices the top by its own square feet, for every home", () => {
    expect(quotedCountertops(quote, house)).toBe(69 * 50 + 100);
    expect(quotedCountertops(quote, { ...house, units: 2 })).toBe(2 * (69 * 50 + 100));
    expect(quotedCountertops(quote, { counter_lf: 0 })).toBe(0);
  });
  it("uses the quoted kitchen when this one isn't measured, and gives up without a number of homes", () => {
    expect(quotedCountertops(quote, { units: 3 })).toBe(7800);
    expect(quotedCountertops(quote, { building_type: "Multifamily", counter_lf: 10 })).toBeNull();
  });
  it("swaps the past countertop bills for the quote and keeps the cabinets", () => {
    const r = ballpark(house, past, 0, quote);
    const lines = r.jobs[0].lines;
    expect(lines.get("Countertops")).toEqual({ past: 30000, here: 3550 });
    expect(lines.get("Cabinets")?.past).toBe(50000);
    expect(lines.has("Cabinets and countertops")).toBe(false);
    expect(r.trades.find((t) => t.trade === "Countertops")?.follows).toBe("Example Stone quote: $50 a sq ft of top, plus $100 a sink");
    expect(r.cautions.join()).toMatch(/vanity tops are not/);
  });
  it("doesn't put the price increase on the quote", () => {
    const lines = ballpark(house, past, 10, quote).jobs[0].lines;
    expect(lines.get("Countertops")?.here).toBe(3550);
    expect(lines.get("Cabinets")?.here).toBeCloseTo(ballpark(house, past, 0, quote).jobs[0].lines.get("Cabinets")!.here * 1.1, 1);
  });
  it("changes nothing where the past countertops can't be told apart, so they never count twice", () => {
    const same = (p: Parameters<typeof ballpark>[1]) => expect(ballpark(house, p, 0, quote)).toEqual(ballpark(house, p));
    same([{ job: withTops, facts: pastFacts, countertops: 0 }]);
    same([{ job: withTops, facts: pastFacts, countertops: 90000 }]);
    same([{ job: job({ status: "active", rows: [{ label: "Cabinets & Countertops", amount: 80000 }] }), facts: pastFacts, countertops: 30000 }]);
  });
  it("warns when the material isn't what was quoted", () => {
    expect(ballpark({ ...house, counter_top: "Granite" }, past, 0, quote).cautions.join()).toMatch(/granite here, quartz in the Example Stone quote/);
  });
  it("counts only bills that are for countertops alone", () => {
    const bill = (category: string, description: string | null, amount: number, cost_type: string | null = null) => ({ category, description, amount, cost_type });
    expect(
      countertopSpend([
        bill("Cabinets & Countertops", "Building A Down Payment Countertops", 100),
        bill("Countertops", null, 10),
        bill("Cabinets & Countertops", "Cabinets and countertops, unit 4", 1000),
        bill("Cabinets & Countertops", "Shipping cabinets", 1000),
        bill("Interior Finishes", "Countertop caulk", 1000),
        bill("Cabinets & Countertops", "Countertops after move-in", 1000, "not_job_cost"),
      ]),
    ).toBe(110);
  });
});

describe("which past jobs to use", () => {
  const plex = job();
  const shop = job({ id: "s", buildingType: "Office Warehouse" });
  it("prefers the same type, then the same kind, and never the other kind", () => {
    expect(closestJobs([plex, shop], "Multifamily")).toEqual({ jobs: [plex], match: "type" });
    expect(closestJobs([plex, shop], "Residential (single family)")).toEqual({ jobs: [plex], match: "kind" });
    expect(closestJobs([plex, shop], "Commercial flex warehouse")).toEqual({ jobs: [shop], match: "type" });
    expect(closestJobs([plex, shop], "Shop / garage")).toEqual({ jobs: [shop], match: "kind" });
    expect(closestJobs([shop], "Residential (single family)")).toEqual({ jobs: [], match: "none" });
    expect(closestJobs([plex, shop], "Land development").jobs).toEqual([]);
  });
  it("uses nothing until the type is known, and never a past job with no type", () => {
    expect(closestJobs([plex, shop], undefined)).toEqual({ jobs: [], match: "none" });
    expect(closestJobs([job({ buildingType: null })], "Multifamily").jobs).toEqual([]);
  });
  it("warns when a different kind is ticked by hand", () => {
    const r = ballpark(house, [{ job: shop, facts: { square_feet: 16000 } }]);
    expect(r.cautions[0]).toMatch(/different kind of building/);
  });
  it("skips leads and jobs without square feet", () => {
    expect(canPrice(plex)).toBe(true);
    expect(canPrice(job({ status: "lead" }))).toBe(false);
    expect(canPrice(job({ squareFeet: null }))).toBe(false);
  });
});
