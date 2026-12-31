// What public maps and the site plan say about a lot: the excavation and utility side
// of a ballpark. Pure functions, used by the form and the page. The map lookups are in
// site-lookup.ts and the plan reading is in plan-scan.ts. Saved with a building's
// answers as JSON text under "site", so it needs no table of its own.
import type { Facts } from "./ballpark";

export type Soil = {
  name: string;
  /** How much of the lot it covers, percent. */
  share: number;
  /** How much of that soil area likely has gravel, in the survey's words ("85% or more"). */
  gravel: string;
  /** How much of that soil area is wet (hydric), same words. */
  wet: string;
  /** Slight, Moderate, Severe or Not rated: the survey's limits for buildings and for septic drain fields. */
  building: string;
  septic: string;
};

/** In every part below, null means that map couldn't be reached. It never means "none". */
export type LotReport = {
  account: string;
  address: string;
  legal: string;
  acres: number | null;
  slopePct: number | null;
  fallFt: number | null;
  soils: Soil[] | null;
  /** Percent of the lot, 0 for none. */
  wetlandPct: number | null;
  floodPct: number | null;
  floodZone: string;
  /** Utilities whose service area covers the lot. Empty = none does. */
  power: string[] | null;
  gas: string[] | null;
  water: string[] | null;
  sewer: string[] | null;
  /** YYYY-MM-DD */
  checkedOn: string;
};

/** A sitework quantity written on the plans, like "Asphalt, 5,000 SF". */
export type SiteItem = { item: string; quantity: string; sheet: string };

export type SiteNotes = { lot?: LotReport; sitework?: SiteItem[] };

export const MAX_SITEWORK = 20;
const MAX_SITE_TEXT = 20_000;

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const num = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const names = (v: unknown): string[] | null => (Array.isArray(v) ? v.map((x) => str(x, 120)).filter(Boolean).slice(0, 4) : null);

export function cleanSitework(v: unknown): SiteItem[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => ({ item: str(rec(x)?.item, 120), quantity: str(rec(x)?.quantity, 60), sheet: str(rec(x)?.sheet, 40) }))
    .filter((x) => x.item && x.quantity)
    .slice(0, MAX_SITEWORK);
}

/** Saved or posted site notes, checked field by field. Anything unreadable is dropped, never guessed at. */
export function readSite(raw: unknown): SiteNotes {
  if (typeof raw !== "string" || !raw || raw.length > MAX_SITE_TEXT) return {};
  let j: Record<string, unknown> | null;
  try {
    j = rec(JSON.parse(raw));
  } catch {
    return {};
  }
  if (!j) return {};
  const out: SiteNotes = {};
  const l = rec(j.lot);
  if (l && str(l.account, 30)) {
    out.lot = {
      account: str(l.account, 30),
      address: str(l.address, 120),
      legal: str(l.legal, 300),
      acres: num(l.acres, 1_000_000),
      slopePct: num(l.slopePct, 500),
      fallFt: num(l.fallFt, 10_000),
      soils: Array.isArray(l.soils)
        ? l.soils
            .map((s) => rec(s))
            .filter((s): s is Record<string, unknown> => !!s && !!str(s.name, 120))
            .slice(0, 4)
            .map((s) => ({ name: str(s.name, 120), share: num(s.share, 100) ?? 0, gravel: str(s.gravel, 20), wet: str(s.wet, 20), building: str(s.building, 20), septic: str(s.septic, 20) }))
        : null,
      wetlandPct: num(l.wetlandPct, 100),
      floodPct: num(l.floodPct, 100),
      floodZone: str(l.floodZone, 20),
      power: names(l.power),
      gas: names(l.gas),
      water: names(l.water),
      sewer: names(l.sewer),
      checkedOn: /^\d{4}-\d{2}-\d{2}$/.test(String(l.checkedOn)) ? String(l.checkedOn) : "",
    };
  }
  const sitework = cleanSitework(j.sitework);
  if (sitework.length) out.sitework = sitework;
  return out;
}

export const hasSite = (s: SiteNotes) => !!s.lot || !!s.sitework?.length;

/** What the lot lookup can answer on the questionnaire. Only what the maps really settle. */
export function answersFromLot(lot: LotReport): { key: string; value: string; note: string }[] {
  const out: { key: string; value: string; note: string }[] = [];
  if (lot.acres) out.push({ key: "lot_size", value: String(lot.acres), note: "borough tax map" }, { key: "lot_unit", value: "Acres", note: "" });
  // Inside a city's area there may still be no main at the lot, and picking City drops the well and
  // septic from the price. So only the other answer is filled in: nobody serves the lot.
  if (lot.water && !lot.water.length) out.push({ key: "water", value: "Well", note: "no water utility is mapped here" });
  if (lot.sewer && !lot.sewer.length) out.push({ key: "sewer", value: "Septic", note: "no sewer utility is mapped here" });
  return out;
}

/** What to say under Water and Sewer when a city or community system covers the lot. They are left for a person to answer. */
export function utilityHints(lot: LotReport): { key: "water" | "sewer"; note: string }[] {
  const hint = (key: "water" | "sewer", who: string[] | null) =>
    who?.length ? [{ key, note: `The lot is in the ${who.join(" and ")} ${key} area. Pick City only if a main reaches it.` }] : [];
  return [...hint("water", lot.water), ...hint("sewer", lot.sewer)];
}

export type SiteLine = { label: string; text: string; link?: { href: string; label: string } };

const LINKS = {
  mea: { href: "https://www.mea.coop/account-services/new-construction", label: "Get MEA's free rough estimate" },
  enstar: { href: "https://www.enstarnaturalgas.com/start-service/", label: "Ask ENSTAR" },
  wasilla: { href: "https://www.cityofwasilla.gov/438/Interactive-Water-Sewer-Utility-Maps", label: "See Wasilla's map of its mains" },
};

const UNREACHED = "That map didn't answer. Look the lot up again later.";
const pct = (n: number) => (n < 1 ? "less than 1%" : `about ${Math.round(n)}%`);
const ft = (n: number) => `${Math.round(n).toLocaleString("en-US")} ft`;

export function excavationLines(lot: LotReport): SiteLine[] {
  const out: SiteLine[] = [];
  if (lot.slopePct === null) out.push({ label: "Slope", text: UNREACHED });
  else out.push({ label: "Slope", text: `${lot.slopePct < 2 ? "Nearly flat" : `About ${Math.round(lot.slopePct)}%`}${lot.fallFt ? `, ${ft(lot.fallFt)} from high to low` : ""}` });
  if (!lot.soils) out.push({ label: "Soil", text: UNREACHED });
  else if (!lot.soils.length) out.push({ label: "Soil", text: "Not covered by the soil survey" });
  else {
    for (const s of lot.soils) out.push({ label: "Soil", text: lot.soils.length > 1 ? `${s.name}, ${pct(s.share)} of the lot` : s.name });
    const main = lot.soils[0];
    if (main.gravel && main.gravel !== "Not rated") out.push({ label: "Gravel", text: `Likely in ${main.gravel} of that soil` });
    if (main.wet && !/^(15% or less|Not rated)$/.test(main.wet)) out.push({ label: "Wet ground", text: `${main.wet} of that soil is wet` });
    if (main.building) out.push({ label: "Building on it", text: limits(main.building) });
    if (main.septic) out.push({ label: "Septic drain field", text: limits(main.septic) });
  }
  out.push({ label: "Wetlands", text: lot.wetlandPct === null ? UNREACHED : lot.wetlandPct > 0 ? `Mapped on ${pct(lot.wetlandPct)} of the lot` : "None mapped" });
  out.push({
    label: "Flood zone",
    text: lot.floodPct === null ? UNREACHED : lot.floodPct > 0 ? `${lot.floodZone ? `Zone ${lot.floodZone}` : "100-year"} on ${pct(lot.floodPct)} of the lot` : "Not in a mapped 100-year flood zone",
  });
  return out;
}

const limits = (v: string) => (v === "Not rated" ? "Not rated" : `${v} limits, per the soil survey`);

export function utilityLines(lot: LotReport): SiteLine[] {
  const served = (who: string[] | null, none: string, some: (names: string) => string) => (!who ? UNREACHED : who.length ? some(who.join(" and ")) : none);
  const has = (who: string[] | null, re: RegExp) => !!who?.some((w) => re.test(w));
  return [
    {
      label: "Power",
      text: served(lot.power, "No electric utility is mapped here", (w) => `${w} serves this area`),
      ...(has(lot.power, /matanuska/i) ? { link: LINKS.mea } : {}),
    },
    {
      label: "Gas",
      text: served(lot.gas, "No gas utility is mapped here", (w) => `${w} serves this area`),
      ...(has(lot.gas, /enstar/i) ? { link: LINKS.enstar } : {}),
    },
    {
      label: "Water",
      text: served(lot.water, "No water utility is mapped here, so plan on a well", (w) => `In the ${w} water area. Check that a main reaches the lot`),
      ...(has(lot.water, /wasilla/i) ? { link: LINKS.wasilla } : {}),
    },
    {
      label: "Sewer",
      text: served(lot.sewer, "No sewer utility is mapped here, so plan on septic", (w) => `In the ${w} sewer area. Check that a main reaches the lot`),
      ...(has(lot.sewer, /wasilla/i) ? { link: LINKS.wasilla } : {}),
    },
  ];
}

/** What the lot changes that past jobs' costs can't price, for the ballpark's Watch for list. */
export function siteCautions(site: SiteNotes, facts: Facts): string[] {
  const lot = site.lot;
  if (!lot) return [];
  const out: string[] = [];
  if (lot.wetlandPct) out.push(`Wetlands are mapped on ${pct(lot.wetlandPct)} of the lot. Fill, permits and lost building area are not priced.`);
  if (lot.floodPct) out.push(`${cap(pct(lot.floodPct))} of the lot is in a 100-year flood zone. Fill, a raised floor and flood insurance are not priced.`);
  if (lot.slopePct !== null && lot.slopePct >= 8) out.push(`The lot slopes about ${Math.round(lot.slopePct)}%. Extra cut and fill is not priced.`);
  const main = lot.soils?.[0];
  if (main?.building === "Severe") out.push("The soil survey gives this lot severe limits for building. Get a soils test before you trust the excavation number.");
  if (main?.septic === "Severe" && facts.sewer !== "City or community") out.push("The soil survey gives this lot severe limits for a septic drain field. An engineered system is not priced.");
  if (main?.gravel === "15% or less") out.push("Little gravel is mapped here, so plan on hauling it in. That is not priced.");
  if (lot.power?.length || lot.gas?.length) out.push("Power and gas are priced from past jobs. A long line to reach this lot would cost more, so get the utilities' own numbers.");
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
