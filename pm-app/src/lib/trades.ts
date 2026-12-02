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
