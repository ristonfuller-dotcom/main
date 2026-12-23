import { describe, expect, it } from "vitest";
import { defaultType } from "@/lib/cost-groups";
import { tradeAveragesByKind, isStandardTrade, mixesKinds, pricingGroup, normalizeType, pickJobs, rowAmount, summarizeJob, tradeOf, tradeRows, typeAverages, NO_TYPE, type HistoryJob } from "@/lib/cost-history";

const job = (id: string, sf: number | null, type: string | null, rows: Record<string, number>, status = "done"): HistoryJob => ({
  id,
  name: id,
  status,
  buildingType: type,
  squareFeet: sf,
  units: null,
  rows: Object.entries(rows).map(([label, amount]) => ({ label, amount })),
});

describe("tradeOf", () => {
  it("lines up the Yardi and bid package names under one trade", () => {
    expect(tradeOf("Plumbing & HVAC").trade).toBe("Plumbing and HVAC");
    expect(tradeOf("Well & Septic")).toEqual({ trade: "Well and septic", section: "Site and land development" });
    expect(tradeOf("Septic system").trade).toBe("Septic");
    expect(tradeOf("Water well drilling").trade).toBe("Well");
    expect(tradeOf("Permits, Engineering & Inspections").section).toBe("Soft costs");
    expect(tradeOf("Architect fees").trade).toBe("Architecture and design");
    expect(tradeOf("Excavation & Sitework").trade).toBe("Excavation and site work");
    expect(tradeOf("Site work").trade).toBe("Excavation and site work");
    expect(tradeOf("Lumber & Building Materials").trade).toBe("Lumber and materials");
    expect(tradeOf("Supplies, Tools & Small Materials").trade).toBe("Supplies and small tools");
    expect(tradeOf("Interior Finishes").trade).toBe("Interior finishes");
    expect(tradeOf("Fire Safety & Access").trade).toBe("Fire protection");
    expect(tradeOf("Something new")).toEqual({ trade: "Something new", section: "Building" });
    expect(tradeOf("In-House Labor").trade).toBe("In-house labor");
    expect(tradeOf("Uncategorized")).toEqual({ trade: "Not sorted yet", section: "Not sorted yet" });
    expect(tradeOf("  ").section).toBe("Not sorted yet");
  });

  it("maps every trade name back to itself and its section", () => {
    for (const name of ["Well", "Septic", "Engineering", "Survey", "Land development", "Concrete and foundation", "Drywall and paint"]) {
      expect(tradeOf(name).trade).toBe(name);
    }
  });
});

// Every category the Harbor View import and hand entries use (amounts made up).
const HARBOR_VIEW_CATEGORIES = [
  "Permits, Engineering & Inspections", "Appraisal & Loan Costs", "Excavation & Sitework", "Taxes & Fees", "Survey", "Trusses",
  "Plans & Printing", "Insurance", "Supplies, Tools & Small Materials", "Temp Heat & Fuel", "Foundation", "Well & Septic", "Flooring",
  "Lumber & Building Materials", "Electrical", "Utility Connections", "Roofing Materials", "Interest & Financing", "Doors & Hardware",
  "Plumbing & HVAC", "Framing & Siding", "Windows", "Cabinets & Countertops", "Drywall & Paint", "Insulation", "Interior Finishes",
  "Dumpsters & Cleanup", "Temporary Facilities", "In-House Labor", "Fire Safety & Access", "Project Management", "Appliances", "Gutters",
  "Paving", "Landscaping", "Land & Closing", "Loan Interest", "Loan Closing & Fees", "Utilities (build)", "Snow Removal", "After move-in",
];

describe("Harbor View categories", () => {
  it("every hard and soft cost category lands on a named trade, none fall through as-is", () => {
    for (const c of HARBOR_VIEW_CATEGORIES.filter((c) => defaultType(c) === "hard" || defaultType(c) === "soft")) {
      expect(isStandardTrade(c), c).toBe(true);
    }
  });

  it("cost types add back up to the job total shown on its Budget page, After move-in left out", () => {
    const rows = Object.fromEntries(HARBOR_VIEW_CATEGORIES.map((c, i) => [c, 1000 + i * 37.11]));
    const s = summarizeJob(job("hv", 16000, "Multifamily", { ...rows, "Plumbing & HVAC": -250.5 }));
    const total = Math.round((Object.values(rows).reduce((a, b) => a + b, 0) - rows["Plumbing & HVAC"] - 250.5 - rows["After move-in"]) * 100) / 100;
    expect(s.buildCost).toBe(total);
    expect(s.notJobCost).toBe(rows["After move-in"]);
    const trades = [...s.byTrade.values()].reduce((a, b) => a + b, 0);
    expect(Math.round(trades * 100) / 100).toBe(Math.round((s.byType.hard + s.byType.soft) * 100) / 100);
  });
});

describe("summarizeJob", () => {
  it("splits costs into cost types, leaves After move-in out of build cost, and trades only from hard and soft costs", () => {
    const s = summarizeJob(
      job("hv", 16000, "Multifamily", { Framing: 100000, "Plumbing & HVAC": 50000, Survey: 3000, "Loan Interest": 20000, "Loan Closing & Fees": 4000, "Land & Closing": 150000, "After move-in utilities": 5000 }),
    );
    expect(s.byType.hard).toBe(150000);
    expect(s.byType.soft).toBe(3000);
    expect(s.byType.interest).toBe(20000);
    expect(s.byType.loan_fees).toBe(4000);
    expect(s.byType.land).toBe(150000);
    expect(s.notJobCost).toBe(5000);
    expect(s.buildCost).toBe(327000);
    expect([...s.byTrade.keys()].sort()).toEqual(["Framing", "Plumbing and HVAC", "Survey"]);
  });

  it("counts a row's parts under the types they were moved to", () => {
    const s = summarizeJob({
      ...job("hv", 1000, "Multifamily", {}),
      rows: [
        { label: "Loan Interest", type: "interest", amount: 4000 },
        { label: "Loan Interest", type: "not_job_cost", amount: 800 },
        { label: "Framing", type: "soft", amount: 100 },
      ],
      notJobCost: 200,
    });
    expect(s.byType.interest).toBe(4000);
    expect(s.byType.soft).toBe(100);
    expect(s.buildCost).toBe(4100);
    expect(s.notJobCost).toBe(1000);
  });

  it("treats blank type and zero square feet as missing", () => {
    const s = summarizeJob(job("x", 0, "  ", { Framing: 1 }));
    expect(s.buildingType).toBe(NO_TYPE);
    expect(s.squareFeet).toBeNull();
  });
});

describe("averages", () => {
  const a = summarizeJob(job("a", 1000, "Multifamily", { Framing: 20000, Well: 10000 }));
  const b = summarizeJob(job("b", 3000, "Multifamily", { Framing: 30000 }));
  const c = summarizeJob(job("c", null, "Multifamily", { Framing: 99999 }));

  it("weights $/sf by size and leaves jobs without square feet out", () => {
    const [m] = typeAverages([a, b, c]);
    expect(m.jobs).toBe(3);
    expect(m.jobsWithSf).toBe(2);
    expect(m.squareFeet).toBe(4000);
    expect(m.perSf.hard).toBe(15); // (30,000 + 30,000) / 4,000
    expect(m.buildPerSf).toBe(15);
    expect(m.buildCost).toBe(159999);
  });

  it("averages each trade only over the jobs that had it", () => {
    const rows = tradeRows([a, b, c]);
    const well = rows.find((r) => r.trade === "Well")!;
    expect(well.perSf).toBe(10);
    expect(well.jobsWithIt).toBe(1);
    const framing = rows.find((r) => r.trade === "Framing")!;
    expect(framing.perSf).toBe(12.5);
    expect([framing.low, framing.high]).toEqual([10, 20]);
    expect(framing.jobsWithIt).toBe(3);
    expect(rows[0].section).toBe("Site and land development");
  });

  it("puts jobs without a type last", () => {
    const n = summarizeJob(job("n", 100, null, { Framing: 1 }));
    const o = summarizeJob(job("o", 100, "Commercial office", { Framing: 1 }));
    expect(typeAverages([n, o]).map((t) => t.buildingType)).toEqual(["Commercial office", NO_TYPE]);
  });
});

describe("rowAmount", () => {
  it("uses spent, and the higher of budget and spent only for jobs under way when asked", () => {
    expect(rowAmount({ budget: 100, actual: 40 }, "done", true)).toBe(40);
    expect(rowAmount({ budget: 100, actual: 40 }, "active", false)).toBe(40);
    expect(rowAmount({ budget: 100, actual: 40 }, "active", true)).toBe(100);
    expect(rowAmount({ budget: 100, actual: 40 }, "punch_list", true)).toBe(100);
    expect(rowAmount({ budget: 100, actual: 140 }, "signed", true)).toBe(140);
    expect(rowAmount({ budget: 100, actual: 0 }, "bidding", true)).toBe(0);
    expect(rowAmount({ budget: 100, actual: 0 }, "lead", true)).toBe(0);
  });
});

describe("trade names that look alike", () => {
  it("keeps materials and look-alike words out of the wrong trade", () => {
    expect(tradeOf("Engineered Lumber").trade).toBe("Lumber and materials");
    expect(tradeOf("Engineered floor joists").trade).toBe("Lumber and materials");
    expect(tradeOf("Engineered trusses").trade).toBe("Trusses");
    expect(tradeOf("Structural engineering").trade).toBe("Engineering");
    expect(tradeOf("Waterproofing").trade).toBe("Waterproofing");
    expect(tradeOf("Outdoor lighting").trade).toBe("Outdoor lighting");
    expect(tradeOf("Fireplace").trade).toBe("Fireplace");
    expect(tradeOf("Lawn sprinklers").trade).toBe("Lawn sprinklers");
    expect(tradeOf("Fire sprinklers").trade).toBe("Fire protection");
    expect(tradeOf("Upgrading").trade).toBe("Upgrading");
    expect(tradeOf("Grading").trade).toBe("Excavation and site work");
    expect(tradeOf("Roofing Materials").trade).toBe("Roofing");
  });
});

describe("building types", () => {
  it("folds old names and spellings into one type", () => {
    expect(normalizeType("multifamily")).toBe("Multifamily");
    expect(normalizeType("4-plex")).toBe("Multifamily");
    expect(normalizeType("Single family")).toBe("Residential (single family)");
    expect(normalizeType(" Garage / shop ")).toBe("Shop / garage");
    expect(normalizeType("Hotel")).toBe("Hotel");
    expect(normalizeType("")).toBe(NO_TYPE);
  });

  it("ignores ticks left over from another type", () => {
    const all = [
      { id: "a", buildingType: "Multifamily" },
      { id: "b", buildingType: "Multifamily" },
      { id: "c", buildingType: "Commercial office" },
    ];
    expect(pickJobs(all, "Commercial office", ["a", "b"]).map((j) => j.id)).toEqual(["c"]);
    expect(pickJobs(all, "Multifamily", ["b"]).map((j) => j.id)).toEqual(["b"]);
    expect(pickJobs(all, "", []).length).toBe(3);
  });
});

describe("homes and commercial buildings stay apart", () => {
  it("sorts types into kinds", () => {
    for (const t of ["4-plex", "Multifamily", "Residential (single family)", "Townhomes", "Six-plex", "Guest house"]) expect(pricingGroup(t), t).toBe("Homes");
    for (const t of ["Office Warehouse", "Commercial flex warehouse", "Shop / garage", "Warehouse", "Commercial office"]) expect(pricingGroup(t), t).toBe("Commercial and shops");
    expect(pricingGroup("Land development")).toBe("Land development");
    expect(pricingGroup(null)).toBe(NO_TYPE);
  });
  it("knows when an average would mix them", () => {
    expect(mixesKinds(["4-plex", "Residential (single family)"])).toBe(false);
    expect(mixesKinds(["4-plex", "Office Warehouse"])).toBe(true);
    expect(mixesKinds(["4-plex", null])).toBe(true);
    expect(mixesKinds([])).toBe(false);
  });
  it("averages each trade by kind, and skips a kind with no square feet", () => {
    const mk = (id: string, buildingType: string | null, squareFeet: number | null, amount: number) =>
      summarizeJob({ id, name: id, status: "done", buildingType, squareFeet, units: null, rows: [{ label: "Plumbing", amount }] });
    const plex = mk("plex", "4-plex", 1000, 20000);
    const house = mk("house", "Residential (single family)", 1000, 30000);
    const shop = mk("shop", "Office Warehouse", 1000, 5000);
    const site = mk("site", null, null, 9000);
    const k = tradeAveragesByKind([shop, plex, house, site]);
    expect(k.map((x) => [x.label, x.byTrade.get("Plumbing")!.perSf])).toEqual([
      ["Homes average", 25],
      ["Commercial and shops average", 5],
    ]);
    expect(tradeAveragesByKind([plex, house]).map((x) => x.label)).toEqual(["Average"]);
  });
});
