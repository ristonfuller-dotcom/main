// Looks a lot up on public maps for the Ballpark page: the Mat-Su Borough's parcels,
// soils, wetlands and flood zones, the State's utility service areas (MEA, ENSTAR, city
// water and sewer), and the USGS elevation service. All free, no keys. Where MEA's and
// ENSTAR's lines actually run isn't public, so this only says who serves the lot.
//
// One map being down never hides the rest: that part comes back null ("didn't answer"),
// which the page shows as such. It is never turned into "none".
import "server-only";
import { todayLocal } from "./format";
import type { LotReport, Soil } from "./site";

const BOROUGH = "https://maps.matsugov.us/map/rest/services/OpenData";
const STATE = "https://maps.commerce.alaska.gov/server/rest/services/Services/CDO_Utilities/MapServer";
const ELEVATION = "https://epqs.nationalmap.gov/v1/json";
const TIMEOUT_MS = 15_000;

/** The one part of fetch used here, so tests can stand in for the maps. */
export type Get = (url: string, init?: RequestInit) => Promise<Response>;

/** A problem worded for the person. */
export class LookupError extends Error {}

/** Why a map couldn't be used, for the server log. The page only says it didn't answer. */
function note(e: unknown) {
  const { message, cause } = e as Error;
  console.warn("[lot-lookup]", message, cause instanceof Error ? `(${cause.message})` : "");
}

type Point = [number, number]; // longitude, latitude
export type Rings = Point[][];
type Feature = { attributes: Record<string, unknown>; geometry?: { rings?: Rings } };

async function getJson(get: Get, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await get(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** One map query. These servers answer 200 with an "error" inside when something is wrong. */
async function query(get: Get, layer: string, params: Record<string, string>): Promise<Feature[]> {
  const body = new URLSearchParams({ ...params, f: "json" });
  const url = `${layer}/query?${body}`;
  // A lot with a long, winding boundary doesn't fit in an address, so it is posted instead.
  const j = url.length < 1800 ? await getJson(get, url) : await getJson(get, `${layer}/query`, { method: "POST", body });
  if (j.error || !Array.isArray(j.features)) throw new Error(`${layer} couldn't answer`);
  return j.features as Feature[];
}

const text = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const quoted = (v: string) => `'${v.replace(/'/g, "''")}'`;

export type LotMatch = { account: string; label: string };

const DIRECTIONS: Record<string, string> = { NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W" };
const STREET_WORDS = /\s+(STREET|ST|ROAD|RD|DRIVE|DR|AVENUE|AVE|LANE|LN|CIRCLE|CIR|COURT|CT|HIGHWAY|HWY|PLACE|PL|WAY|LOOP|SPUR|TRAIL|TRL|BOULEVARD|BLVD)\.?$/;

/** "1234 South Example Drive, Wasilla AK" -> "1234 S EXAMPLE", which the borough's "1234 S Example Dr" starts with. */
export function addressStart(q: string): string {
  const words = q
    .toUpperCase()
    .split(",")[0]
    .replace(/[^0-9A-Z' -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ");
  if (words.length > 2 && DIRECTIONS[words[1]]) words[1] = DIRECTIONS[words[1]];
  const all = words.join(" ");
  const bare = all.replace(STREET_WORDS, "");
  return /[A-Z]{2}/.test(bare) ? bare : all;
}

const PARCEL_NUMBER = /^(?=.*\d)(?=.*[A-Z])[0-9A-Z-]{8,18}$/;

const titled = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** Lots that match an address or a borough tax account number. */
export async function findLots(typed: string, get: Get = fetch): Promise<LotMatch[]> {
  const account = typed.replace(/\s/g, "").toUpperCase();
  try {
    if (PARCEL_NUMBER.test(account) && !/^\d+ /.test(typed.trim())) {
      const found = await query(get, `${BOROUGH}/Cadastral_Parcels/FeatureServer/0`, {
        where: `ACCOUNT=${quoted(account)} OR TAXID_LOKI=${quoted(account)}`,
        outFields: "ACCOUNT,LEGAL",
        returnGeometry: "false",
      });
      return found.map((f) => ({ account: text(f.attributes.ACCOUNT), label: text(f.attributes.LEGAL) || text(f.attributes.ACCOUNT) })).filter((m) => m.account);
    }
    const start = addressStart(typed);
    const number = /^\d+/.exec(start)?.[0];
    if (!number || start.length < 5) throw new LookupError("Type the street number and name, or the borough tax account number.");
    const search = async (like: string) =>
      query(get, `${BOROUGH}/PublicSafety_Addresses/MapServer/0`, {
        where: `UPPER(ADDRESS) LIKE ${quoted(like)}`,
        outFields: "ADDRESS,COMMUNITY,ACCOUNT",
        returnGeometry: "false",
        orderByFields: "ADDRESS",
        resultRecordCount: "40",
      });
    let found = await search(`${start}%`);
    // "1204 Example" when the borough has "1204 N Example Rd".
    if (!found.length) {
      const name = start.slice(number.length).trim().replace(/^[NSEW] /, "");
      if (name.length > 2) found = await search(`${number} %${name}%`);
    }
    const lots = new Map<string, LotMatch>();
    for (const { attributes: a } of found) {
      const acct = text(a.ACCOUNT);
      const label = [text(a.ADDRESS), titled(text(a.COMMUNITY))].filter(Boolean).join(", ");
      if (acct && !lots.has(acct)) lots.set(acct, { account: acct, label });
    }
    return [...lots.values()].slice(0, 8);
  } catch (e) {
    if (e instanceof LookupError) throw e;
    note(e);
    throw new LookupError("The borough's map didn't answer. Try again in a minute.");
  }
}

/** Inside a shape, counting its holes. */
export function inside([x, y]: Point, rings: Rings): boolean {
  let hit = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
  }
  return hit;
}

/** An even grid of points inside the lot, used to work out how much of it a soil or wetland covers. */
export function gridInside(rings: Rings, n = 24): Point[] {
  const all = rings.flat();
  if (!all.length) return [];
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p: Point = [x0 + ((i + 0.5) / n) * (x1 - x0), y0 + ((j + 0.5) / n) * (y1 - y0)];
      if (inside(p, rings)) out.push(p);
    }
  }
  return out;
}

/** Up to nine points spread across the lot. */
export function spread(points: Point[]): Point[] {
  if (points.length <= 9) return points;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, w, y0, h] = [Math.min(...xs), Math.max(...xs) - Math.min(...xs), Math.min(...ys), Math.max(...ys) - Math.min(...ys)];
  const picked = new Set<Point>();
  for (const fx of [0, 0.5, 1]) {
    for (const fy of [0, 0.5, 1]) {
      const at: Point = [x0 + fx * w, y0 + fy * h];
      const far = (p: Point) => ((p[0] - at[0]) / (w || 1)) ** 2 + ((p[1] - at[1]) / (h || 1)) ** 2;
      picked.add(points.reduce((best, p) => (far(p) < far(best) ? p : best)));
    }
  }
  return [...picked];
}

const FT_PER_DEGREE = 365_600; // of latitude, around Wasilla

/** The lot's overall slope (percent) and its high-to-low drop (feet), from ground heights in feet. Needs four points. */
export function slopeOf(heights: { at: Point; ft: number }[]): { slopePct: number; fallFt: number } | null {
  if (heights.length < 4) return null;
  const mean = (f: (h: (typeof heights)[number]) => number) => heights.reduce((t, h) => t + f(h), 0) / heights.length;
  const [cx, cy, cz] = [mean((h) => h.at[0]), mean((h) => h.at[1]), mean((h) => h.ft)];
  // Best-fitting flat surface through the points: its tilt is the slope.
  let [sxx, sxy, syy, sxz, syz] = [0, 0, 0, 0, 0];
  for (const h of heights) {
    const x = (h.at[0] - cx) * FT_PER_DEGREE * Math.cos((cy * Math.PI) / 180);
    const y = (h.at[1] - cy) * FT_PER_DEGREE;
    const z = h.ft - cz;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxz += x * z;
    syz += y * z;
  }
  const d = sxx * syy - sxy * sxy;
  if (!(d > 1e-6 * sxx * syy)) return null; // the points are in a line
  const tilt = Math.hypot((sxz * syy - syz * sxy) / d, (syz * sxx - sxz * sxy) / d);
  const all = heights.map((h) => h.ft);
  return { slopePct: Math.round(tilt * 1000) / 10, fallFt: Math.round(Math.max(...all) - Math.min(...all)) };
}

/** How much of the lot one or more shapes cover, percent. */
const share = (points: Point[], shapes: Feature[]) =>
  points.length ? (points.filter((p) => shapes.some((f) => inside(p, f.geometry?.rings ?? []))).length / points.length) * 100 : 0;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** "85 % or more" -> "85% or more"; "Severely limiting" -> "Severe". */
const percentWords = (v: unknown) => text(v).replace(/(\d) %/g, "$1%").replace(/^not rated$/i, "Not rated");
const limitWord = (v: unknown) => {
  const s = text(v).toLowerCase();
  return s.startsWith("slight") ? "Slight" : s.startsWith("moderate") ? "Moderate" : s.startsWith("severe") ? "Severe" : s ? "Not rated" : "";
};
/** The survey's names are in capitals: "KNIK SILT LOAM, UNDULATING" -> "Knik silt loam, undulating". */
const soilName = (v: unknown) => {
  const s = text(v).toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function soilsOn(points: Point[], found: Feature[]): Soil[] {
  const byName = new Map<string, Soil>();
  for (const f of found) {
    const name = soilName(f.attributes.MUNAME);
    const part = share(points, [f]);
    if (!name || part <= 0) continue;
    const had = byName.get(name);
    if (had) had.share = round1(had.share + part);
    else {
      byName.set(name, {
        name,
        share: round1(part),
        gravel: percentWords(f.attributes.GRAVLSOILS),
        wet: percentWords(f.attributes.HYDRICSOIL),
        building: limitWord(f.attributes.BUILDSITES),
        septic: limitWord(f.attributes.DRAINFIELD),
      });
    }
  }
  return [...byName.values()].sort((a, b) => b.share - a.share).slice(0, 4);
}

/** Everything the maps say about one lot, by its borough tax account number. */
export async function lookUpLot(account: string, address = "", get: Get = fetch): Promise<LotReport> {
  if (!/^[0-9A-Z-]{4,18}$/.test(account)) throw new LookupError("That isn't a borough tax account number.");
  const parcels = await query(get, `${BOROUGH}/Cadastral_Parcels/FeatureServer/0`, {
    where: `ACCOUNT=${quoted(account)}`,
    // The layer also has owners' names and mailing addresses. They aren't asked for.
    outFields: "ACCOUNT,LEGAL,TAXACRE,ACRES",
    returnGeometry: "true",
    outSR: "4326",
    geometryPrecision: "7",
  }).catch((e) => {
    note(e);
    throw new LookupError("The borough's map didn't answer. Try again in a minute.");
  });
  const rings = parcels.flatMap((p) => p.geometry?.rings ?? []);
  const points = gridInside(rings);
  if (!parcels.length || !points.length) throw new LookupError("The borough has no map of that lot yet.");

  const lot = { geometry: JSON.stringify({ rings, spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryPolygon" };
  const over = { ...lot, inSR: "4326", spatialRel: "esriSpatialRelIntersects", returnGeometry: "true", outSR: "4326", maxAllowableOffset: "0.00002", geometryPrecision: "6" };
  // The point nearest the middle of the lot stands for it on the service area maps.
  const mid: Point = [points.reduce((t, p) => t + p[0], 0) / points.length, points.reduce((t, p) => t + p[1], 0) / points.length];
  const center = points.reduce((best, p) => (Math.hypot(p[0] - mid[0], p[1] - mid[1]) < Math.hypot(best[0] - mid[0], best[1] - mid[1]) ? p : best));
  const whoServes = (layer: number) =>
    query(get, `${STATE}/${layer}`, {
      geometry: center.map((n) => n.toFixed(6)).join(","),
      geometryType: "esriGeometryPoint",
      inSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      outFields: "UtilityName",
      returnGeometry: "false",
    }).then((fs) => [...new Set(fs.map((f) => text(f.attributes.UtilityName).replace(/,? (Inc\.?|LLC)$/i, "")).filter(Boolean))]);
  const height = async (at: Point) => {
    const j = await getJson(get, `${ELEVATION}?${new URLSearchParams({ x: at[0].toFixed(6), y: at[1].toFixed(6), units: "Feet", wkid: "4326", includeDate: "false" })}`);
    // An empty height isn't sea level, and a no-data number like -1000000 isn't ground.
    const feet = parseFloat(String(j.value));
    return feet > -300 && feet < 21_000 ? { at, ft: feet } : null;
  };
  const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch((e) => (note(e), null));

  const [soils, wetlands, flood, power, water, sewer, gas, ...heights] = await Promise.all([
    orNull(query(get, `${BOROUGH}/Environment_Soils/MapServer/0`, { ...over, outFields: "MUNAME,HYDRICSOIL,GRAVLSOILS,BUILDSITES,DRAINFIELD" })),
    orNull(query(get, `${BOROUGH}/Environment_Wetlands_CookInlet/FeatureServer/0`, { ...over, outFields: "GeoComp" })),
    orNull(query(get, `${BOROUGH}/Hazards_FloodZone/FeatureServer/0`, { ...over, outFields: "FLD_ZONE" })),
    orNull(whoServes(90)),
    orNull(whoServes(91)),
    orNull(whoServes(92)),
    orNull(whoServes(93)),
    ...spread(points).map((p) => orNull(height(p))),
  ]);

  const slope = slopeOf(heights.filter((h): h is { at: Point; ft: number } => !!h));
  // One that only clips the lot's edge can fall between the points. It still counts.
  const covered = (fs: Feature[] | null) => (!fs ? null : fs.length ? Math.max(0.1, round1(share(points, fs))) : 0);
  const floodPct = covered(flood);
  const p = parcels[0].attributes;
  const acres = Number(p.TAXACRE) || Number(p.ACRES) || null;
  return {
    account,
    address: text(address).slice(0, 120),
    legal: text(p.LEGAL).slice(0, 300),
    acres: acres ? Math.round(acres * 1000) / 1000 : null,
    slopePct: slope?.slopePct ?? null,
    fallFt: slope?.fallFt ?? null,
    soils: soils ? soilsOn(points, soils) : null,
    wetlandPct: covered(wetlands),
    floodPct,
    floodZone: floodPct ? text(flood?.[0]?.attributes.FLD_ZONE) : "",
    power,
    gas,
    water,
    sewer,
    checkedOn: todayLocal(),
  };
}
