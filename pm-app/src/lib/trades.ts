// Common trade packages for putting a job out to bid. "work" is a plain first
// draft of the scope, used only until the trade has been on a job: after that a
// new package starts from the last one (src/lib/scope-start.ts). Who buys, hauls
// or rents what is never filled in for the office; it's offered as one-tap ideas.
export type TradeTemplate = { trade: string; title: string; work: string[]; ideas: string[] };

export const TRADES: TradeTemplate[] = [
  { trade: "Site work", title: "Site work and excavation", work: ["Clearing and excavation", "Backfill and compaction", "Rough grading"], ideas: ["Erosion control", "Import fill and gravel", "Haul off spoils", "Compaction testing"] },
  { trade: "Utilities", title: "Water, sewer and site utilities", work: ["Water service to the building", "Sewer service to the building", "Trenching and backfill"], ideas: ["Tap and connection fees", "Testing and inspections"] },
  { trade: "Concrete", title: "Foundation and flatwork", work: ["Footings and foundation walls or slab", "Rebar", "Garage and exterior flatwork"], ideas: ["Under-slab insulation", "Pump truck", "Cold-weather protection and heat"] },
  { trade: "Framing", title: "Framing labor", work: ["Floor, wall and roof framing", "Wall and roof sheathing", "Set windows and exterior doors", "Stairs", "Blocking for cabinets, grab bars and TV mounts", "Hardware and fasteners"], ideas: ["Fire blocking", "Crane", "Attic and crawl space access hatches"] },
  { trade: "Roofing", title: "Roofing", work: ["Underlayment and roofing", "Flashings and vents"], ideas: ["Ice and water shield", "Tear-off"] },
  { trade: "Windows", title: "Windows and exterior doors (supply)", work: ["Supply windows", "Supply exterior doors"], ideas: ["Delivery to site", "Screens", "Hardware"] },
  { trade: "Siding", title: "Siding and exterior trim", work: ["Siding", "Exterior trim"], ideas: ["Housewrap and taping", "Soffit and fascia"] },
  { trade: "Plumbing", title: "Plumbing, rough and finish", work: ["Rough-in", "Finish and set fixtures", "Testing"], ideas: ["Water heaters", "Fixtures (supply)", "Gas piping", "Utility connections"] },
  { trade: "Mechanical", title: "Heating and ventilation", work: ["Boiler or furnace", "Heat distribution", "Bath fans"], ideas: ["HRV/ERV", "Controls and thermostats", "Startup and balancing", "Dryer vents and exhaust caps"] },
  { trade: "Electrical", title: "Electrical, rough and finish", work: ["Service and panels", "Rough wiring", "Devices and light fixtures"], ideas: ["Light fixtures (supply)", "Smoke and CO detectors", "Temporary power", "Low voltage"] },
  { trade: "Fire sprinklers", title: "Fire sprinklers", work: ["Design and engineering", "Install the sprinkler system", "Testing and certification"], ideas: ["Fire marshal permit"] },
  { trade: "Insulation", title: "Insulation", work: ["Wall, ceiling and rim insulation", "Vapor barrier"], ideas: ["Air sealing", "Blower door test"] },
  { trade: "Drywall", title: "Drywall hang, tape and finish", work: ["Hang drywall", "Tape and finish"], ideas: ["Fire-rated assemblies", "Texture", "Corner bead and trims"] },
  { trade: "Painting", title: "Painting", work: ["Prime and paint walls and ceilings", "Paint doors and trim"], ideas: ["Exterior", "Primer and two coats"] },
  { trade: "Flooring", title: "Flooring", work: ["Supply and install flooring"], ideas: ["Floor prep and leveling", "Transitions", "Base"] },
  { trade: "Cabinets", title: "Cabinets and countertops", work: ["Cabinets", "Countertops"], ideas: ["Hardware", "Delivery and install", "Appliance install"] },
  { trade: "Finish carpentry", title: "Interior doors and trim", work: ["Interior doors", "Base and casing"], ideas: ["Door hardware", "Closet shelving", "Appliance install"] },
  { trade: "Gutters", title: "Gutters", work: ["Gutters and downspouts"], ideas: ["Downspout extensions", "Heat tape"] },
  { trade: "Paving", title: "Paving and driveways", work: ["Base prep and grading", "Paving"], ideas: ["Striping"] },
  { trade: "Landscaping", title: "Landscaping", work: ["Final grade", "Topsoil", "Seed or sod"], ideas: ["Plantings"] },
  { trade: "Cleaning", title: "Final cleaning", work: ["Final clean before turnover"], ideas: ["Construction clean", "Window cleaning"] },
];

/** Does a sub's trade match a package's trade? Loose on purpose ("Plumbing & Heating" matches "Plumbing"). */
export function tradeMatches(subTrade: string | null | undefined, packageTrade: string | null | undefined): boolean {
  const a = (subTrade ?? "").toLowerCase().trim();
  const b = (packageTrade ?? "").toLowerCase().trim();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const word = (s: string) => s.split(/[^a-z]+/).find((w) => w.length > 2) ?? s;
  return word(a) === word(b);
}

const ownTrade = (trade: string | null | undefined) => TRADES.find((t) => t.trade.toLowerCase() === (trade ?? "").trim().toLowerCase()) ?? TRADES.find((t) => tradeMatches(t.trade, trade));

/** One-tap ideas while writing a scope: what this trade is often asked for, then what any trade is. */
export const subIdeas = (trade: string | null | undefined) => [...(ownTrade(trade)?.ideas ?? []), "Permits", "Inspections", "All materials", "Equipment and lifts", "Cleanup and haul-off", "One-year warranty"];
export const PROVIDE_IDEAS = ["Materials", "Dumpster on site", "Equipment and lifts", "Inspections", "Permits", "Temporary power and heat"];

/** The first draft of a scope for a trade that has never been on a job. */
export const firstScope = (trade: string | null | undefined) => ownTrade(trade)?.work ?? ["All work for this trade shown on the plans"];

/**
 * Before January 2027 the app put these five on every package by itself. Nobody chose them,
 * so a package that still has them all isn't something to learn from.
 */
const OLD_STOCK = ["Permits and inspections for this trade", "All materials", "Cleanup and haul-off of your debris", "Equipment and lifts", "One-year warranty"];
export const isOldStock = (labels: string[]) => OLD_STOCK.every((l) => labels.includes(l));

export type ChecklistItem = { id: string; label: string; is_alternate: boolean };
export type ChecklistAnswer = { bid_id: string; item_id: string; answer: "in" | "out" | "price"; amount: number | null; note: string | null };

/**
 * Line the bids up item by item. "With everything in" is the base price plus
 * anything a sub priced separately (alternates not counted), so bids that
 * left something out don't look cheaper than they are.
 */
export function levelBids(items: ChecklistItem[], bids: { id: string; amount: number }[], answers: ChecklistAnswer[]) {
  const by = new Map(answers.map((a) => [`${a.bid_id}:${a.item_id}`, a]));
  const base = items.filter((i) => !i.is_alternate);
  return bids.map((b) => {
    const extra = base.reduce((t, i) => {
      const a = by.get(`${b.id}:${i.id}`);
      return t + (a?.answer === "price" ? Number(a.amount ?? 0) : 0);
    }, 0);
    const out = base.filter((i) => by.get(`${b.id}:${i.id}`)?.answer === "out").map((i) => i.label);
    const unanswered = base.filter((i) => !by.has(`${b.id}:${i.id}`)).map((i) => i.label);
    return { bidId: b.id, base: Number(b.amount), extra, total: Number(b.amount) + extra, out, unanswered };
  });
}
