// Live weather from the National Weather Service (api.weather.gov): free, no
// key, official US forecasts and alerts. Default place is Wasilla; Settings can
// change it. Results are kept for 5 minutes so the briefing and questions
// don't hit the weather service over and over.
//
// The parsing below works on the plain JSON the weather service returns, so it
// can be tested without the internet.
import { sunDay, daylightChange } from "./sun";
import { buildWind, readingOf, span, stationsNear, type RawObservation, type RawStation, type Reading, type Wind } from "./wind";

export { span };

export type Place = { name: string; lat: number; lon: number };
export const WASILLA: Place = { name: "Wasilla", lat: 61.5814, lon: -149.4394 };
/** The spot set in Settings > Jarvis, or Wasilla. */
export const placeFrom = (s: { weather_place?: unknown; weather_lat?: unknown; weather_lon?: unknown } | null | undefined): Place =>
  s && s.weather_lat != null && s.weather_lon != null ? { name: (s.weather_place as string) || WASILLA.name, lat: Number(s.weather_lat), lon: Number(s.weather_lon) } : WASILLA;

export type DayOutlook = {
  date: string; // YYYY-MM-DD (Alaska)
  name: string; // "Monday"
  high: number | null; // °F
  low: number | null; // °F
  summary: string; // "Light snow likely"
  windMaxMph: number | null;
  gustMaxMph: number | null;
  snowIn: number; // expected snow, inches
  precipPct: number | null;
};

export type Alert = { event: string; headline: string; severity: string; ends: string | null };

export type Weather = {
  place: string;
  asOf: string; // ISO time
  /** windMph and gustMph are measured (wind.now), never the forecast; null when no station has a recent reading. */
  now: { tempF: number | null; feelsLikeF: number | null; windMph: number | null; gustMph: number | null; text: string | null };
  today: DayOutlook | null;
  next24: { snowIn: number; gustMaxMph: number | null; lowF: number | null; precipStarts: string | null; precipText: string | null };
  sun: { sunrise: string | null; sunset: string | null; daylightMin: number; changeMin: number };
  alerts: Alert[];
  days: DayOutlook[]; // 7-day outlook
  wind?: Wind; // missing only in briefings saved before wind was added
};

const TZ = "America/Anchorage";
const akDay = (d: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
/** Midnight in Alaska on that date, summer (UTC-8) or winter (UTC-9). */
const akMidnight = (day: string) => {
  const summer = Date.parse(`${day}T00:00:00-08:00`);
  return akDay(new Date(summer)) === day ? summer : summer + 3600000;
};
const cToF = (c: number | null | undefined) => (c == null ? null : Math.round((c * 9) / 5 + 32));
const kmhToMph = (k: number | null | undefined) => (k == null ? null : Math.round(k * 0.621371));
const mmToIn = (mm: number) => mm / 25.4;

/** "10 to 20 mph" -> 20 */
export function maxMph(text: string | null | undefined): number | null {
  const nums = (text ?? "").match(/\d+/g)?.map(Number) ?? [];
  return nums.length ? Math.max(...nums) : null;
}

type Period = {
  name: string;
  startTime: string;
  endTime: string;
  isDaytime: boolean;
  temperature: number;
  temperatureUnit?: string;
  windSpeed?: string;
  shortForecast?: string;
  probabilityOfPrecipitation?: { value: number | null } | null;
};
type GridValue = { validTime: string; value: number | null };
type Grid = { uom?: string; values?: GridValue[] };

/** Grid values inside [from, to): amounts are shared out by overlap. */
function gridIn(g: Grid | undefined, from: number, to: number) {
  return (g?.values ?? [])
    .map((v) => {
      const [s, e] = span(v.validTime);
      const overlap = Math.max(0, Math.min(e, to) - Math.max(s, from));
      return { value: v.value, share: e > s ? overlap / (e - s) : 0 };
    })
    .filter((v) => v.share > 0 && v.value != null) as { value: number; share: number }[];
}
const sumIn = (g: Grid | undefined, from: number, to: number) => gridIn(g, from, to).reduce((s, v) => s + v.value * v.share, 0);
const maxIn = (g: Grid | undefined, from: number, to: number) => {
  const v = gridIn(g, from, to).map((x) => x.value);
  return v.length ? Math.max(...v) : null;
};
const isKmh = (g: Grid | undefined) => !g?.uom || /km_h/.test(g.uom);
const isMm = (g: Grid | undefined) => !g?.uom || /mm/.test(g.uom);

export type RawWeather = {
  forecast: { properties: { periods: Period[] } };
  hourly?: { properties: { periods: Period[] } } | null;
  grid?: { properties: { windGust?: Grid; snowfallAmount?: Grid; windSpeed?: Grid; windDirection?: Grid } } | null;
  latest?: {
    properties: {
      temperature?: { value: number | null };
      windChill?: { value: number | null };
      heatIndex?: { value: number | null };
      textDescription?: string | null;
      timestamp?: string;
    };
  } | null;
  readings?: Reading[];
  alerts?: { features: { properties: { event: string; headline?: string | null; severity?: string; ends?: string | null; expires?: string | null } }[] } | null;
};

/** Turn the weather service's answers into what Jarvis needs. */
export function parseWeather(raw: RawWeather, place: Place, now: Date = new Date()): Weather {
  const periods = raw.forecast.properties.periods ?? [];
  const grid = raw.grid?.properties;
  const gust = (from: number, to: number) => {
    const g = maxIn(grid?.windGust, from, to);
    return g == null ? null : isKmh(grid?.windGust) ? kmhToMph(g) : Math.round(g);
  };
  const snow = (from: number, to: number) => {
    const s = sumIn(grid?.snowfallAmount, from, to);
    return Math.round((isMm(grid?.snowfallAmount) ? mmToIn(s) : s) * 10) / 10;
  };

  // One line per calendar day: the daytime period gives the high, the night the low.
  const byDay = new Map<string, DayOutlook>();
  for (const p of periods) {
    const date = akDay(p.startTime);
    const d =
      byDay.get(date) ??
      ({ date, name: p.isDaytime ? p.name : p.name.replace(/ ?(Night|Tonight)$/i, "") || "Tonight", high: null, low: null, summary: "", windMaxMph: null, gustMaxMph: null, snowIn: 0, precipPct: null } as DayOutlook);
    const t = p.temperatureUnit === "C" ? cToF(p.temperature) : p.temperature;
    if (p.isDaytime) {
      d.high = t;
      d.name = p.name;
      d.summary = p.shortForecast ?? d.summary;
    } else {
      d.low = t;
      if (!d.summary) d.summary = p.shortForecast ?? "";
    }
    const w = maxMph(p.windSpeed);
    if (w != null) d.windMaxMph = Math.max(d.windMaxMph ?? 0, w);
    const pop = p.probabilityOfPrecipitation?.value;
    if (pop != null) d.precipPct = Math.max(d.precipPct ?? 0, pop);
    byDay.set(date, d);
  }
  const days = [...byDay.values()].slice(0, 7);
  for (const d of days) {
    const from = akMidnight(d.date);
    const to = akMidnight(akDay(new Date(from + 36 * 3600000)));
    d.gustMaxMph = gust(from, to);
    d.snowIn = snow(from, to);
  }

  const t0 = now.getTime();
  const t24 = t0 + 86400000;
  const hourly = raw.hourly?.properties.periods ?? [];
  const wet = hourly.find((h) => Date.parse(h.endTime) > t0 && (h.probabilityOfPrecipitation?.value ?? 0) >= 50);
  const nightLows = periods.filter((p) => !p.isDaytime && Date.parse(p.startTime) < t24).map((p) => p.temperature);

  // A station that has stopped reporting keeps serving its last temperature: past 2 hours, use the forecast.
  const o = raw.latest?.properties.timestamp && t0 - Date.parse(raw.latest.properties.timestamp) > 2 * 3600000 ? undefined : raw.latest?.properties;
  const wind = buildWind(raw.readings ?? [], grid, now);
  const tempF = cToF(o?.temperature?.value);
  const feels = cToF(o?.windChill?.value ?? o?.heatIndex?.value) ?? tempF;
  const today = akDay(now);
  const sd = sunDay(today, place.lat, place.lon);

  return {
    place: place.name,
    asOf: now.toISOString(),
    now: {
      tempF: tempF ?? (hourly[0] ? hourly[0].temperature : null),
      feelsLikeF: feels ?? null,
      windMph: wind.now?.mph ?? null,
      gustMph: wind.now?.gustMph ?? null,
      text: o?.textDescription || hourly[0]?.shortForecast || null,
    },
    today: byDay.get(today) ?? days[0] ?? null,
    next24: {
      snowIn: snow(t0, t24),
      gustMaxMph: gust(t0, t24),
      lowF: nightLows.length ? Math.min(...nightLows) : null,
      precipStarts: wet ? wet.startTime : null,
      precipText: wet?.shortForecast ?? null,
    },
    sun: {
      sunrise: sd.sunrise?.toISOString() ?? null,
      sunset: sd.sunset?.toISOString() ?? null,
      daylightMin: Math.round(sd.daylightMin),
      changeMin: Math.round(daylightChange(today, place.lat, place.lon) * 10) / 10,
    },
    alerts: (raw.alerts?.features ?? []).map((f) => ({
      event: f.properties.event,
      headline: f.properties.headline ?? f.properties.event,
      severity: f.properties.severity ?? "Unknown",
      ends: f.properties.ends ?? f.properties.expires ?? null,
    })),
    days,
    wind,
  };
}

// ---- fetching (server only) -------------------------------------------------

// Only changed for testing against a stand-in weather service.
const NWS = (process.env.NWS_BASE_URL || "https://api.weather.gov").replace(/\/+$/, "");
const UA = "JobManager/1.0 (construction job software; weather for daily briefing)";
const cache = new Map<string, { at: number; data: Weather }>();
const CACHE_MS = 5 * 60 * 1000;

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/geo+json" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Weather service ${r.status} for ${new URL(url).pathname}`);
  return (await r.json()) as T;
}
const soft = <T,>(p: Promise<T>) => p.catch((e) => (console.warn("[weather]", (e as Error).message), null));

/** Live weather for a place. Throws if the weather service can't be reached. */
export async function getWeather(place: Place = WASILLA): Promise<Weather> {
  const key = `${place.lat.toFixed(3)},${place.lon.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const point = await get<{ properties: { forecast: string; forecastHourly: string; forecastGridData: string; observationStations: string } }>(
    `${NWS}/points/${place.lat.toFixed(4)},${place.lon.toFixed(4)}`,
  );
  const p = point.properties;
  const stations = soft(get<{ features: RawStation[] }>(p.observationStations));
  const [forecast, hourly, grid, alerts, st] = await Promise.all([
    get<RawWeather["forecast"]>(p.forecast),
    soft(get<NonNullable<RawWeather["hourly"]>>(p.forecastHourly)),
    soft(get<NonNullable<RawWeather["grid"]>>(p.forecastGridData)),
    soft(get<NonNullable<RawWeather["alerts"]>>(`${NWS}/alerts/active?point=${place.lat.toFixed(4)},${place.lon.toFixed(4)}`)),
    stations,
  ]);
  const id = st?.features?.[0]?.properties.stationIdentifier;
  const now = new Date();
  const since = new Date(Math.floor(now.getTime() / 60000) * 60000 - 3 * 3600000).toISOString().replace(".000Z", "Z");
  const [latest, ...readings] = await Promise.all([
    id ? soft(get<NonNullable<RawWeather["latest"]>>(`${NWS}/stations/${encodeURIComponent(id)}/observations/latest`)) : null,
    ...stationsNear(st?.features ?? [], place).map(async (s) => {
      const obs = await soft(get<{ features: RawObservation[] }>(`${NWS}/stations/${encodeURIComponent(s.id)}/observations?start=${encodeURIComponent(since)}`));
      return readingOf(s, obs?.features ?? [], now);
    }),
  ]);
  const data = parseWeather({ forecast, hourly, grid, latest, alerts, readings: readings.filter((r): r is Reading => r != null) }, place, now);
  cache.set(key, { at: Date.now(), data });
  return data;
}
