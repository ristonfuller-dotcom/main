// Wind you can plan a lift around: what nearby stations measured, and what's forecast.
// The two are never mixed. A reading always carries its station, how far away it is and
// when it was taken; an old, failed or missing reading is left out, never filled in from
// the forecast.
//
// Airport stations (four-letter K/P codes) are maintained and sit in the open, so the
// nearest one with a fresh reading is the one we lead with. Home and roadside stations are
// often sheltered or unchecked, so they only show for comparison, unless there's no
// airport reading. Works on the weather service's plain JSON, so it can be tested offline.
import type { Place } from "./weather";

type Measure = { value: number | null; unitCode?: string; qualityControl?: string } | null | undefined;
export type RawObservation = { properties: { timestamp?: string; windSpeed?: Measure; windGust?: Measure; windDirection?: Measure } };
export type RawStation = { geometry?: { coordinates?: [number, number] } | null; properties: { stationIdentifier: string; name?: string } };
type GridValue = { validTime: string; value: number | null };
type Grid = { uom?: string; values?: GridValue[] };
export type RawWindGrid = { windSpeed?: Grid; windGust?: Grid; windDirection?: Grid } | null | undefined;

export type Station = { id: string; name: string; miles: number; toward: string; airport: boolean };
export type Reading = Station & {
  at: string; // ISO time of the reading
  mph: number;
  gustMph: number | null;
  from: string | null; // "NE": where it blows from; null when calm or variable
  peak3hMph: number | null; // strongest speed or gust it reported in the last 3 hours
};
export type WindHour = { at: string; mph: number | null; gustMph: number | null; from: string | null };
export type Wind = {
  now: Reading | null;
  others: Reading[]; // nearest first
  /** Stations differ enough that one number doesn't describe the area. */
  uneven: boolean;
  hours: WindHour[]; // forecast for the site itself, hour by hour, next 24 hours
  peak: WindHour | null; // the strongest of those hours
};

/** How far to look, and how many stations to ask. */
export const MAX_MILES = 25;
const MAX_STATIONS = 8;
/** Airport reports can be hourly, plus up to 20 minutes of checking by the weather service. */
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

/** The stations worth asking: the nearest airports, then the nearest of the rest. */
export function stationsNear(list: RawStation[], place: Place): Station[] {
  const all = list
    .flatMap((s) => {
      const c = s.geometry?.coordinates;
      if (!c) return [];
      const id = s.properties.stationIdentifier;
      return [{ id, name: s.properties.name?.trim() || id, airport: /^[KP][A-Z]{3}$/.test(id), ...milesTo(place, { lat: c[1], lon: c[0] }) }];
    })
    .filter((s) => s.miles <= MAX_MILES)
    .sort((a, b) => a.miles - b.miles);
  const airports = all.filter((s) => s.airport).slice(0, 4);
  const rest = all.filter((s) => !s.airport).slice(0, MAX_STATIONS - airports.length);
  return [...airports, ...rest].sort((a, b) => a.miles - b.miles);
}

/** A checked wind speed in mph, or null: failed the weather service's checks, or can't be real. */
function mph(m: Measure): number | null {
  if (m?.value == null || /^[XQB]$/.test(m.qualityControl ?? "")) return null;
  const unit = m.unitCode ?? "";
  const v = m.value * (/m_s-1/.test(unit) ? 2.236936 : /kn/.test(unit) ? 1.150779 : 0.6213712);
  return v < 0 || v > 200 ? null : v;
}

/** The station's newest usable reading, or null when there's none recent enough to trust. */
export function readingOf(station: Station, raw: RawObservation[], now: Date): Reading | null {
  const obs = raw
    .map((o) => ({ at: Date.parse(o.properties.timestamp ?? ""), speed: mph(o.properties.windSpeed), gust: mph(o.properties.windGust), dir: o.properties.windDirection?.value ?? null }))
    .filter((o) => Number.isFinite(o.at) && o.at <= now.getTime() + 5 * 60000)
    .sort((a, b) => b.at - a.at);
  // The newest report may still be waiting on its checks (speed blank): use the one before it.
  const last = obs.find((o) => o.speed != null);
  if (!last || now.getTime() - last.at > STALE_MIN * 60000) return null;
  const speed = Math.round(last.speed!);
  const peaks = obs.filter((o) => now.getTime() - o.at <= 3 * 3600000).flatMap((o) => [o.speed, o.gust]).filter((v): v is number => v != null);
  return {
    ...station,
    at: new Date(last.at).toISOString(),
    mph: speed,
    gustMph: last.gust != null && Math.round(last.gust) > speed ? Math.round(last.gust) : null,
    from: speed > 0 && last.dir != null ? compass(last.dir) : null,
    peak3hMph: peaks.length ? Math.round(Math.max(...peaks)) : null,
  };
}

/** The reading to lead with, and the rest. */
export function pickReading(readings: Reading[]): Pick<Wind, "now" | "others" | "uneven"> {
  const near = [...readings].sort((a, b) => a.miles - b.miles);
  const now = near.find((r) => r.airport) ?? near[0] ?? null;
  // Compared airport to airport: a sheltered back yard reading low isn't news.
  const fair = near.filter((r) => r.airport);
  const gap = (of: (r: Reading) => number) => (fair.length > 1 ? Math.max(...fair.map(of)) - Math.min(...fair.map(of)) : 0);
  return { now, others: near.filter((r) => r !== now), uneven: gap((r) => r.mph) >= UNEVEN_MPH || gap((r) => r.gustMph ?? r.mph) >= UNEVEN_MPH };
}

/** "2026-12-19T12:00:00+00:00/PT3H" -> start and end times (ms). */
export function span(validTime: string): [number, number] {
  const [start, dur] = validTime.split("/");
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(dur ?? "") ?? [];
  const ms = ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 60000;
  const s = Date.parse(start);
  return [s, s + (ms || 3600000)];
}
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
    const read = (g: Grid | undefined) => {
      const v = mph({ value: valueAt(g, look), unitCode: g?.uom });
      return v == null ? null : Math.round(v);
    };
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
/** "NE 16 mph, gusts 28" / "Calm" */
export const windText = (w: { mph: number | null; gustMph: number | null; from: string | null }) =>
  w.mph == null && w.gustMph == null ? "Not known" : w.mph === 0 && !w.gustMph ? "Calm" : `${w.from ? `${w.from} ` : ""}${w.mph ?? "–"} mph${w.gustMph && w.gustMph > (w.mph ?? 0) ? `, gusts ${w.gustMph}` : ""}`;
/** "Wasilla Airport, 6.2 mi W, 1:56 PM" */
export const sourceText = (r: Reading) => `${r.name}, ${r.miles} mi ${r.toward}, ${clock(r.at)}`;

/** The wind as Jarvis is given it: measured and forecast kept apart, short enough to always fit. */
export function windFacts(w: Wind, now: Date = new Date()) {
  const reading = (r: Reading) => ({ station: r.name, milesAway: r.miles, directionToStation: r.toward, kind: r.airport ? "airport" : "home or roadside", takenAt: clock(r.at), minutesOld: Math.max(0, Math.round((now.getTime() - Date.parse(r.at)) / 60000)), mph: r.mph, gustMph: r.gustMph, blowingFrom: r.from, strongestLast3HoursMph: r.peak3hMph });
  return {
    measuredNow: w.now ? reading(w.now) : "No station nearby has a recent reading.",
    // Airports first, so the one that disagrees is never the one cut.
    otherStations: [...w.others].sort((a, b) => Number(b.airport) - Number(a.airport)).slice(0, 3).map(reading),
    stationsDisagree: w.uneven,
    forecastAtTheSite: {
      strongestNext24Hours: w.peak ? { at: clock(w.peak.at), day: new Date(w.peak.at).toLocaleDateString("en-US", { timeZone: "America/Anchorage", weekday: "long" }), wind: windText(w.peak) } : null,
      hourly: w.hours.slice(0, 12).map((h) => `${clock(h.at)}: ${windText(h)}`),
    },
  };
}
