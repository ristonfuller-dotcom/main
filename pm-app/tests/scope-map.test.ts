import { describe, expect, it } from "vitest";
import { buildScopeMap, isPerTrade, itemKey, missingFromJob, namesLine, type MapAnswer, type MapItem } from "@/lib/scope-map";

const packages = [
  { id: "fr", title: "Framing labor", trade: "Framing", status: "awarded" },
  { id: "el", title: "Electrical", trade: "Electrical", status: "awarded" },
  { id: "pl", title: "Plumbing", trade: "Plumbing", status: "awarded" },
  { id: "dw", title: "Drywall", trade: "Drywall", status: "bidding" },
];
const items: MapItem[] = [
  { id: "f1", scope_id: "fr", label: "Fire blocking", is_alternate: false },
  { id: "f2", scope_id: "fr", label: "Blocking for cabinets, grab bars", is_alternate: false },
  { id: "f3", scope_id: "fr", label: "All materials", is_alternate: false },
  { id: "f4", scope_id: "fr", label: "Stairs", is_alternate: false },
  { id: "f5", scope_id: "fr", label: "Deck", is_alternate: true },
  { id: "e1", scope_id: "el", label: "Temp power", is_alternate: false },
  { id: "e2", scope_id: "el", label: "Fire caulking at penetrations", is_alternate: false },
  { id: "e3", scope_id: "el", label: "All materials", is_alternate: false },
  { id: "e4", scope_id: "el", label: "Fire blocking", is_alternate: false },
  { id: "p1", scope_id: "pl", label: "Fire Caulking at penetrations", is_alternate: false },
  { id: "p2", scope_id: "pl", label: "Blocking for cabinets & grab bars", is_alternate: false },
  { id: "d1", scope_id: "dw", label: "Texture", is_alternate: false },
];
const awards = [
  { scope_id: "fr", sub_id: "s1", sub: "Chugach Framing", bid_id: "b1" },
  { scope_id: "el", sub_id: "s2", sub: "Knik Electric", bid_id: "b2" },
  { scope_id: "pl", sub_id: "s3", sub: "Sun Plumbing", bid_id: null }, // contract with no bid: no answers
];
const a = (bid_id: string, item_id: string, answer: MapAnswer["answer"], amount: number | null = null): MapAnswer => ({ bid_id, item_id, answer, amount });
const answers = [
  a("b1", "f1", "out"),
  a("b1", "f2", "in"),
  a("b1", "f3", "out"),
  a("b1", "f4", "price", 4000),
  a("b2", "e1", "out"),
  a("b2", "e2", "in"),
  a("b2", "e3", "in"),
  a("b2", "e4", "in"),
];

describe("scope map", () => {
  const rows = buildScopeMap({ packages, items, awards, answers, overrides: [] });
  const row = (label: string) => rows.find((r) => r.label === label)!;

  it("treats the same item in different words as one", () => {
    expect(itemKey("Blocking for cabinets, grab bars")).toBe(itemKey("blocking for cabinets & grab bars"));
    expect(itemKey("Fire Caulking at penetrations")).toBe(itemKey("fire caulking at  penetrations"));
    expect(isPerTrade("All materials")).toBe(true);
    expect(isPerTrade("Stairs")).toBe(false);
    expect(isPerTrade("Cleanup and haul-off of your debris")).toBe(true);
    expect(isPerTrade("One-year warranty")).toBe(true);
  });

  it("flags an item one sub left out and nobody else carries as a gap", () => {
    expect(row("Temp power")).toMatchObject({ state: "gap", leftOutBy: [{ sub: "Knik Electric", package: "Electrical" }] });
  });

  it("is owned when another awarded sub carries what one left out", () => {
    // Framing left fire blocking out; electrical has it in.
    expect(row("Fire blocking")).toMatchObject({ state: "owned", carriedBy: [{ sub: "Knik Electric", package: "Electrical" }] });
  });

  it("flags an item only priced as an extra", () => {
    expect(row("Stairs")).toMatchObject({ state: "extra", pricedBy: [{ sub: "Chugach Framing", package: "Framing labor", amount: 4000 }] });
  });

  it("takes a bid with no line answers as the whole scope, less what the bid leaves out", () => {
    const mine = items.filter((i) => i.scope_id === "fr");
    const now = buildScopeMap({ packages, items: mine, awards: [{ ...awards[0], bid_id: "new", exclusions: "Permits\nStairs and railings" }], answers, overrides: [] });
    expect(now.find((r) => r.label === "Fire blocking")!.state).toBe("owned");
    expect(now.find((r) => r.label === "Stairs")).toMatchObject({ state: "gap", leftOutBy: [{ sub: "Chugach Framing", package: "Framing labor" }] });
    expect(namesLine("Window trim", "Set windows and exterior doors")).toBe(false);
    expect(namesLine("Setting of windows\nset exterior door and window", "Set windows and exterior doors")).toBe(true);
  });

  it("flags an item the awarded sub never answered", () => {
    const only = buildScopeMap({ packages, items: items.filter((i) => i.scope_id === "pl"), awards, answers, overrides: [] });
    expect(only.every((r) => r.state === "unanswered")).toBe(true);
    const fire = rows.find((r) => r.key === itemKey("Fire caulking at penetrations"))!;
    // Electrical has it in, plumbing (no answers) didn't say: owned by electrical.
    expect(fire.state).toBe("owned");
    expect(fire.unansweredBy.map((x) => x.sub)).toEqual(["Sun Plumbing"]);
  });

  it("keeps per-trade items apart per package, and a sub leaving theirs out is a gap", () => {
    expect(rows.find((r) => r.label === "All materials (Framing)")).toMatchObject({ state: "gap", perTrade: true });
    expect(rows.find((r) => r.label === "All materials (Electrical)")).toMatchObject({ state: "owned" });
  });

  it("shows items on packages not awarded yet as open, and skips alternates", () => {
    expect(row("Texture").state).toBe("open");
    expect(rows.find((r) => r.label === "Deck")).toBeUndefined();
  });

  it("flags two awarded subs carrying the same item", () => {
    const both = buildScopeMap({
      packages,
      items,
      awards,
      answers: [...answers.filter((x) => x.item_id !== "f1"), a("b1", "f1", "in")],
      overrides: [],
    });
    expect(both.find((r) => r.label === "Fire blocking")).toMatchObject({ state: "double" });
    // Worst first.
    expect(both.map((r) => r.state).indexOf("double")).toBeLessThan(both.map((r) => r.state).indexOf("owned"));
  });

  it("lets the office say who handles an item", () => {
    const done = buildScopeMap({ packages, items, awards, answers, overrides: [{ item_key: itemKey("Temp power"), handled_by: "Us", note: null }] });
    expect(done.find((r) => r.label === "Temp power")).toMatchObject({ state: "handled", handledBy: "Us" });
  });

  it("puts gaps first", () => {
    expect(rows[0].state).toBe("gap");
  });
});

describe("often missed between trades", () => {
  it("lists what no package mentions", () => {
    const missing = missingFromJob(["Fire blocking", "Temporary power and lights", "Gutters", "Per plans."]).map((m) => m.label);
    expect(missing).not.toContain("Fire blocking");
    expect(missing).not.toContain("Temporary power");
    expect(missing).not.toContain("Gutters and downspouts");
    expect(missing).toContain("Fire caulking at penetrations");
    expect(missing).toContain("Dumpsters");
  });
});
