// Common trade packages for putting a job out to bid. The "What's included" text
// is a starting point; edit it per job. Subs see it with the plans.
export type TradeTemplate = { trade: string; title: string; description: string };

export const TRADES: TradeTemplate[] = [
  { trade: "Site work", title: "Site work and excavation", description: "Clearing, excavation, backfill, compaction and rough grading per plans. Spoils handling. Exclude: utilities unless listed." },
  { trade: "Utilities", title: "Water, sewer and site utilities", description: "Water and sewer services from main or well/septic to the building, trenching and backfill, connections and tests per plans." },
  { trade: "Concrete", title: "Foundation and flatwork", description: "Footings, foundation walls or slab, rebar, insulation under slab if shown, garage and exterior flatwork per plans." },
  { trade: "Framing", title: "Framing labor", description: "Floor, wall and roof framing, sheathing, blocking, stairs, and setting windows and exterior doors. State whether materials are included." },
  { trade: "Roofing", title: "Roofing", description: "Underlayment, ice and water shield, roofing, flashings, vents and trim per plans. Include warranty." },
  { trade: "Windows", title: "Windows and exterior doors (supply)", description: "Supply windows and exterior doors per schedule. State lead time and delivery." },
  { trade: "Siding", title: "Siding and exterior trim", description: "Housewrap, siding, soffit, fascia and exterior trim per plans and elevations." },
  { trade: "Plumbing", title: "Plumbing, rough and finish", description: "Rough-in, water heaters, fixtures, finish, tests and permits per plans. State fixture allowance if any." },
  { trade: "Mechanical", title: "Heating and ventilation", description: "Boiler or furnace, distribution, HRV/ERV and bath fans, controls, startup and permits per plans." },
  { trade: "Electrical", title: "Electrical, rough and finish", description: "Service, panels, rough wiring, devices, fixtures (state allowance), smoke/CO detectors, low voltage if listed, and permits." },
  { trade: "Fire sprinklers", title: "Fire sprinklers", description: "Design, permits, install and testing of the sprinkler system per code and plans." },
  { trade: "Insulation", title: "Insulation", description: "Wall, ceiling and rim insulation, vapor barrier and air sealing to meet energy requirements on plans." },
  { trade: "Drywall", title: "Drywall hang, tape and finish", description: "Hang, tape, finish and texture per plans, including fire-rated assemblies between units. Level of finish:" },
  { trade: "Painting", title: "Painting", description: "Prime and paint walls, ceilings, doors and trim. Interior and/or exterior as listed. State number of colors and coats." },
  { trade: "Flooring", title: "Flooring", description: "Supply and install flooring per finish schedule, including prep, transitions and base where listed." },
  { trade: "Cabinets", title: "Cabinets and countertops", description: "Supply and install cabinets, countertops and hardware per kitchen and bath layouts." },
  { trade: "Finish carpentry", title: "Interior doors and trim", description: "Interior doors, casing, base, shelving and hardware installed per plans." },
  { trade: "Gutters", title: "Gutters", description: "Gutters and downspouts per plans." },
  { trade: "Paving", title: "Paving and driveways", description: "Base prep, grading and paving of drives and parking per site plan." },
  { trade: "Landscaping", title: "Landscaping", description: "Final grade, topsoil, seed or sod, and plantings per site plan." },
  { trade: "Cleaning", title: "Final cleaning", description: "Construction clean and final clean of all units before turnover." },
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

/**
 * The scope checklist subs answer with their bid: each item is in their
 * price, left out, or priced separately. Common items first, then a few for
 * the trade. Edit them per package.
 */
const COMMON_ITEMS = ["Permits and inspections for this trade", "All materials", "Cleanup and haul-off of your debris", "Equipment and lifts", "One-year warranty"];
const TRADE_ITEMS: Record<string, string[]> = {
  "Site work": ["Erosion control", "Import fill and gravel", "Haul off spoils", "Compaction testing"],
  Utilities: ["Tap and connection fees", "Trenching and backfill", "Testing and inspections"],
  Concrete: ["Rebar", "Under-slab insulation", "Pump truck", "Cold-weather protection and heat"],
  Framing: ["Set windows and exterior doors", "Stairs", "Blocking for cabinets, grab bars and TV mounts", "Hardware and fasteners"],
  Roofing: ["Ice and water shield", "Flashings and vents", "Tear-off (if any)"],
  Windows: ["Delivery to site", "Screens", "Hardware"],
  Siding: ["Housewrap and taping", "Soffit and fascia", "Exterior trim"],
  Plumbing: ["Water heaters", "Fixtures (supply)", "Fixtures (install)", "Gas piping", "Utility connections"],
  Mechanical: ["HRV/ERV", "Bath fans", "Controls and thermostats", "Startup and balancing"],
  Electrical: ["Service and meter base", "Light fixtures (supply)", "Light fixtures (install)", "Smoke and CO detectors", "Temporary power"],
  "Fire sprinklers": ["Design and engineering", "Fire marshal permit", "Testing and certification"],
  Insulation: ["Vapor barrier", "Air sealing", "Blower door test"],
  Drywall: ["Fire-rated assemblies", "Texture", "Corner bead and trims"],
  Painting: ["Exterior", "Doors and trim", "Primer and two coats"],
  Flooring: ["Floor prep and leveling", "Transitions", "Base"],
  Cabinets: ["Countertops", "Hardware", "Delivery and install"],
  "Finish carpentry": ["Door hardware", "Closet shelving", "Base and casing"],
  Gutters: ["Downspouts and extensions", "Heat tape"],
  Paving: ["Base prep and grading", "Striping"],
  Landscaping: ["Topsoil", "Seed or sod", "Plantings"],
  Cleaning: ["Window cleaning", "Each unit before turnover"],
};

export function checklistFor(trade: string | null | undefined): string[] {
  const key = Object.keys(TRADE_ITEMS).find((k) => tradeMatches(k, trade));
  return [...COMMON_ITEMS, ...(key ? TRADE_ITEMS[key] : [])];
}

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
