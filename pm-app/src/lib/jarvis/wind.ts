// Wind you can plan a lift around: what nearby airports measured, and what's forecast.
// The two are never mixed. A reading always carries its airport, how far away it is and
// when it was taken; an old or missing reading is left out, never filled in from the
// forecast.
//
// Measured wind comes from the airports' own reports (aviationweather.gov). The weather
// service's station feed for the Valley lists no stations and often leaves the wind blank.
// Works on plain JSON, so it can be tested offline.
import type { Place } from "./weather";

/** One airport report as aviationweather.gov gives it: speeds in knots, temperature in Celsius. */
export type RawReport = {
  icaoId: string;
  name?: string | null;
  lat?: number | null;
  lon?: number | null;
  obsTime?: number | null; // seconds
  wdir?: number | string | null; // degrees, or "VRB"
  wspd?: number | null;
  wgst?: number | null;
  temp?: number | null;
  rawOb?: string | null;
};
type GridValue = { validTime: string; value: number | null };
type Grid = { uom?: string; values?: GridValue[] };
export type RawWindGrid = { windSpeed?: Grid; windGust?: Grid; windDirection?: Grid } | null | undefined;

export type Reading = {
  id: string;
  name: string; // "Wasilla Airport"
  miles: number;
  toward: string; // direction from the site to the airport
  at: string; // ISO time of the reading
  mph: number;
  gustMph: number | null; // null when the airport reported no gusts
  from: string | null; // "NE": where it blows from; null when calm or variable
  peak3h: { mph: number; at: string } | null; // strongest it reported in the last 3 hours
  tempF: number | null;
  feelsF: number | null;
};
export type WindHour = { at: string; mph: number | null; gustMph: number | null; from: string | null };
export type Wind = {
  now: Reading | null;
  others: Reading[]; // nearest first
  /** Another airport nearby reports much stronger wind than the one we lead with. */
  uneven: boolean;
  hours: WindHour[]; // forecast for the site itself, hour by hour, next 24 hours
  peak: WindHour | null; // the strongest of those hours
};

/** How far to look, and how many airports to show. */
export const MAX_MILES = 25;
const MAX_AIRPORTS = 4;
/** Airports report hourly, sooner when the weather changes. Past this, one has been missed. */
export const STALE_MIN = 90;
const UNEVEN_MPH = 10;

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
const rad = (d: number) => (d * Math.PI) / 180;

/** Miles between two points, and the direction from the first to the second. */
export function milesTo(a: { lat: number; lon: number }, b: { lat: number; lon: number }): { miles: number; toward: string } {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  const y = Math.sin(dLon) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
  return { miles: Math.round(3958.8 * 2 * Math.asin(Math.sqrt(h)) * 10) / 10, toward: compass((Math.atan2(y, x) * 180) / Math.PI) };
}

/** The square to ask for: everything within MAX_MILES of the site. */
export function boxAround(place: { lat: number; lon: number }): string {
  const dLat = MAX_MILES / 69;
  const dLon = dLat / Math.cos(rad(place.lat));
  return [place.lat - dLat, place.lon - dLon, place.lat + dLat, place.lon + dLon].map((v) => v.toFixed(2)).join(",");
}

const KNOT = 1.150779;
/** A speed that can be real, in mph, not rounded. */
const knots = (v: number | null | undefined) => (typeof v !== "number" || !(v >= 0 && v <= 170) ? null : v * KNOT);

/** "Wasilla Arpt, AK, US" -> "Wasilla Airport" */
export const airportName = (r: Pick<RawReport, "icaoId" | "name">) =>
  (r.name ?? "").split(",")[0].replace(/\bArpt\b/, "Airport").replace(/\bMuni\b/, "Municipal Airport").replace(/\bFld\b/, "Field").replace(/\bIntl\b/, "International").trim() || r.icaoId;

/** The strongest gust since the last report, from its remarks: "PK WND 05027/1827" (27 knots at 18:27 UTC). */
function peakRemark(raw: string | null | undefined, reportAt: number): { mph: number; at: number } | null {
  const m = /PK WND \d{3}(\d{2,3})\/(\d{2})?(\d{2})\b/.exec(raw ?? "");
  const mph = m && knots(Number(m[1]));
  if (!m || mph == null) return null;
  const d = new Date(reportAt);
  let at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), m[2] ? Number(m[2]) : d.getUTCHours(), Number(m[3]));
  if (at > reportAt) at -= m[2] ? 24 * 3600000 : 3600000;
  return { mph, at };
}

/** The weather service's wind chill formula; it applies at 50 degrees or colder with some wind. */
export function windChillF(tempF: number, mph: number): number {
  if (tempF > 50 || mph < 3) return Math.round(tempF);
  const v = mph ** 0.16;
  return Math.round(35.74 + 0.6215 * tempF - 35.75 * v + 0.4275 * tempF * v);
}

/** Each nearby airport's newest usable report, nearest first. */
export function readingsFrom(reports: RawReport[], place: Place, now: Date): Reading[] {
  const byAirport = new Map<string, RawReport[]>();
  for (const r of reports) if (r.lat != null && r.lon != null && r.obsTime) byAirport.set(r.icaoId, [...(byAirport.get(r.icaoId) ?? []), r]);
  const t = now.getTime();
  const out: Reading[] = [];
  for (const [id, list] of byAirport) {
    const where = milesTo(place, { lat: list[0].lat!, lon: list[0].lon! });
    if (where.miles > MAX_MILES) continue;
    const obs = list
      .map((r) => ({ r, at: r.obsTime! * 1000, speed: knots(r.wspd), gust: knots(r.wgst) }))
      .filter((o) => o.at <= t + 5 * 60000)
      .sort((a, b) => b.at - a.at);
    const last = obs.find((o) => o.speed != null);
    if (!last || t - last.at > STALE_MIN * 60000) continue;
    const mph = Math.round(last.speed!);
    const gust = last.gust == null ? null : Math.round(last.gust);
    const peak = obs
      .flatMap((o) => [{ mph: Math.max(o.speed ?? 0, o.gust ?? 0), at: o.at }, peakRemark(o.r.rawOb, o.at)])
      .filter((p): p is { mph: number; at: number } => p != null && p.mph > 0 && t - p.at <= 3 * 3600000)
      .reduce<{ mph: number; at: number } | null>((a, p) => (!a || p.mph > a.mph ? p : a), null);
    const tempF = typeof last.r.temp === "number" ? (last.r.temp * 9) / 5 + 32 : null;
    out.push({
      id,
      name: airportName(last.r),
      ...where,
      at: new Date(last.at).toISOString(),
      mph,
      gustMph: gust != null && gust > mph ? gust : null,
      from: mph > 0 && typeof last.r.wdir === "number" ? compass(last.r.wdir) : null,
      peak3h: peak ? { mph: Math.round(peak.mph), at: new Date(peak.at).toISOString() } : null,
      tempF: tempF == null ? null : Math.round(tempF),
      feelsF: tempF == null ? null : windChillF(tempF, last.speed!),
    });
  }
  return out.sort((a, b) => a.miles - b.miles).slice(0, MAX_AIRPORTS);
}

/** The nearest airport leads; the rest are for comparison. */
export function pickReading(near: Reading[]): Pick<Wind, "now" | "others" | "uneven"> {
  const [now = null, ...others] = near;
  const top = (r: Reading) => r.gustMph ?? r.mph;
  return { now, others, uneven: now != null && others.some((r) => r.mph - now.mph >= UNEVEN_MPH || top(r) - top(now) >= UNEVEN_MPH) };
}

/** "2026-12-19T12:00:00+00:00/PT3H" -> start and end times (ms). */
export function span(validTime: string): [number, number] {
  const [start, dur] = validTime.split("/");
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(dur ?? "") ?? [];
  const ms = ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 60000;
  const s = Date.parse(start);
  return [s, s + (ms || 3600000)];
}
/** A forecast speed in mph, or null when it can't be real. */
const speed = (v: number | null, unit = "") => {
  const m = v == null ? null : v * (/m_s-1/.test(unit) ? 2.236936 : /kn/.test(unit) ? KNOT : 0.6213712);
  return m == null || m < 0 || m > 200 ? null : Math.round(m);
};
const valueAt = (g: Grid | undefined, t: number) => g?.values?.find((v) => {
  const [s, e] = span(v.validTime);
  return t >= s && t < e;
})?.value ?? null;

/** The next 24 hours at the site's own forecast square (about 1.5 miles across). */
export function windHours(grid: RawWindGrid, now: Date): WindHour[] {
  if (!grid?.windSpeed?.values?.length) return [];
  const first = Math.floor(now.getTime() / 3600000) * 3600000;
  const out: WindHour[] = [];
  for (let i = 0; i < 24; i++) {
    const t = first + i * 3600000;
    // The first hour is already under way: look up "now", not the top of the hour.
    const look = i === 0 ? now.getTime() : t;
    const read = (g: Grid | undefined) => speed(valueAt(g, look), g?.uom);
    const dir = valueAt(grid.windDirection, look);
    const h = { at: new Date(t).toISOString(), mph: read(grid.windSpeed), gustMph: read(grid.windGust), from: dir == null ? null : compass(dir) };
    if (h.mph != null || h.gustMph != null) out.push(h);
  }
  return out;
}
const strength = (h: WindHour) => Math.max(h.gustMph ?? 0, h.mph ?? 0);

export function buildWind(readings: Reading[], grid: RawWindGrid, now: Date): Wind {
  const hours = windHours(grid, now);
  return { ...pickReading(readings), hours, peak: hours.length ? hours.reduce((a, b) => (strength(b) > strength(a) ? b : a)) : null };
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Anchorage", hour: "numeric", minute: "2-digit" });
/** "16 mph, gusts up to 25" / "Calm" (the owner's wording, Dec 22, 2026) */
export const windText = (w: { mph: number | null; gustMph: number | null }) =>
  w.mph == null && w.gustMph == null ? "Not known" : w.mph === 0 && !w.gustMph ? "Calm" : `${w.mph ?? "–"} mph${w.gustMph && w.gustMph > (w.mph ?? 0) ? `, gusts up to ${w.gustMph}` : ""}`;
/** "From the NE. Wasilla Airport, 7.6 mi W, 9:56 AM" */
export const sourceText = (r: Reading) => `${r.from ? `From the ${r.from}. ` : ""}${r.name}, ${r.miles} mi ${r.toward}, ${clock(r.at)}`;

/** The wind as Jarvis is given it: measured and forecast kept apart, short enough to always fit. */
export function windFacts(w: Wind, now: Date = new Date()) {
  const reading = (r: Reading) => ({ airport: r.name, milesAway: r.miles, directionToAirport: r.toward, takenAt: clock(r.at), minutesOld: Math.max(0, Math.round((now.getTime() - Date.parse(r.at)) / 60000)), wind: windText(r), blowingFrom: r.from, strongestLast3Hours: r.peak3h ? `${r.peak3h.mph} mph at ${clock(r.peak3h.at)}` : null });
  return {
    measuredNow: w.now ? reading(w.now) : "No airport nearby has a recent reading.",
    otherAirports: w.others.map(reading),
    strongerNearby: w.uneven,
    forecastAtTheSite: {
      strongestNext24Hours: w.peak ? { at: clock(w.peak.at), day: new Date(w.peak.at).toLocaleDateString("en-US", { timeZone: "America/Anchorage", weekday: "long" }), wind: windText(w.peak), blowingFrom: w.peak.from } : null,
      hourly: w.hours.slice(0, 12).map((h) => `${clock(h.at)}: ${windText(h)}`),
    },
  };
}
