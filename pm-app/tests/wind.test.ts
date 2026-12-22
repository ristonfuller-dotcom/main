// Wind: which airport leads, what's thrown out, and that a forecast never passes for a reading.
import { describe, expect, it } from "vitest";
import { airportName, boxAround, buildWind, compass, milesTo, pickReading, readingsFrom, sourceText, windChillF, windFacts, windHours, windText, type RawReport } from "@/lib/jarvis/wind";

const NOW = new Date("2026-12-22T23:30:00Z"); // 2:30 PM Alaska
const SITE = { name: "Site", lat: 61.58, lon: -149.3 };
const WASILLA = { icaoId: "PAWS", name: "Wasilla Arpt, AK, US", lat: 61.572, lon: -149.54 };
const PALMER = { icaoId: "PAAQ", name: "Palmer Muni, AK, US", lat: 61.595, lon: -149.089 };
const report = (a: typeof WASILLA, min: number, wspd: number | null, wgst: number | null = null, more: Partial<RawReport> = {}): RawReport => ({ ...a, obsTime: NOW.getTime() / 1000 - min * 60, wdir: 50, wspd, wgst, temp: -5, ...more });
const iso = (min: number) => new Date(NOW.getTime() - min * 60000).toISOString();

describe("readings", () => {
  it("turns an airport's report into the wind the way the owner wants it said", () => {
    const [r] = readingsFrom([report(WASILLA, 34, 14, 22)], SITE, NOW);
    expect(windText(r)).toBe("16 mph, gusts up to 25");
    expect(sourceText(r)).toBe(`From the NE. Wasilla Airport, ${r.miles} mi W, 1:56 PM`);
    expect(r).toMatchObject({ tempF: 23, feelsF: windChillF(23, 14 * 1.150779) });
  });
  it("uses the newest report that has a wind speed", () => {
    const [r] = readingsFrom([report(WASILLA, 85, 30, 40), report(WASILLA, 5, null), report(WASILLA, 25, 10)], SITE, NOW);
    expect(r).toMatchObject({ mph: 12, gustMph: null, at: iso(25) });
    expect(windText(r)).toBe("12 mph");
  });
  it("finds the strongest of the last 3 hours, remarks included, and when it was", () => {
    const peak = (more: Partial<RawReport>) => readingsFrom([report(WASILLA, 34, 14, 22, more), report(WASILLA, 94, 18, 23), report(WASILLA, 200, 40, 60)], SITE, NOW)[0].peak3h;
    expect(peak({})).toEqual({ mph: 26, at: iso(94) });
    expect(peak({ rawOb: "METAR PAWS 222256Z AUTO 06014G22KT RMK AO2 PK WND 05027/2227 SLP853" })).toEqual({ mph: 31, at: "2026-12-22T22:27:00.000Z" });
    expect(peak({ rawOb: "RMK AO2 PK WND 05031/40 SLP853" })).toEqual({ mph: 36, at: "2026-12-22T22:40:00.000Z" });
  });
  it("leaves out old, impossible, future and far-off reports", () => {
    expect(readingsFrom([report(WASILLA, 91, 30)], SITE, NOW)).toEqual([]);
    expect(readingsFrom([report(WASILLA, 5, 900)], SITE, NOW)).toEqual([]);
    expect(readingsFrom([report(WASILLA, 5, -1)], SITE, NOW)).toEqual([]);
    expect(readingsFrom([report(WASILLA, -60, 30)], SITE, NOW)).toEqual([]);
    expect(readingsFrom([report({ icaoId: "PANC", name: "Anchorage Intl, AK, US", lat: 61.17, lon: -150.0 }, 5, 30)], SITE, NOW)).toEqual([]);
    expect(readingsFrom([], SITE, NOW)).toEqual([]);
  });
  it("reads calm as calm and variable as no direction", () => {
    const [calm] = readingsFrom([report(WASILLA, 5, 0, null, { wdir: 0 })], SITE, NOW);
    expect([windText(calm), calm.from]).toEqual(["Calm", null]);
    expect(readingsFrom([report(WASILLA, 5, 3, null, { wdir: "VRB" })], SITE, NOW)[0].from).toBeNull();
  });
  it("leads with the nearest airport and warns only when another is much stronger", () => {
    const lead = (w: number, p: number) => pickReading(readingsFrom([report(PALMER, 5, p), report(WASILLA, 5, w)], SITE, NOW));
    expect(lead(12, 35)).toMatchObject({ now: { id: "PAAQ" }, others: [{ id: "PAWS" }], uneven: false });
    expect(lead(35, 12).uneven).toBe(true);
    expect(pickReading([])).toEqual({ now: null, others: [], uneven: false });
  });
  it("names airports, measures distance and asks for the right square", () => {
    expect(["Palmer Muni, AK, US", "Anchorage/Merrill Fld, AK, US", null].map((name) => airportName({ icaoId: "PXXX", name }))).toEqual(["Palmer Municipal Airport", "Anchorage/Merrill Field", "PXXX"]);
    expect(milesTo(SITE, { lat: 61.58, lon: -149.09 })).toMatchObject({ toward: "E" });
    expect(milesTo(SITE, { lat: 62.58, lon: -149.3 }).miles).toBeCloseTo(69.1, 0);
    expect(boxAround(SITE)).toBe("61.22,-150.06,61.94,-148.54");
  });
  it("matches the weather service's wind chill chart", () => expect([windChillF(20, 20), windChillF(0, 15), windChillF(20, 2), windChillF(60, 20)]).toEqual([4, -19, 20, 60]));
});

describe("the forecast", () => {
  const grid = {
    windSpeed: { uom: "wmoUnit:km_h-1", values: [{ validTime: "2026-12-22T21:00:00+00:00/PT6H", value: 16.1 }, { validTime: "2026-12-23T03:00:00+00:00/PT20H", value: 32.2 }] },
    windGust: { uom: "wmoUnit:km_h-1", values: [{ validTime: "2026-12-23T06:00:00+00:00/PT2H", value: 64.4 }] },
    windDirection: { uom: "wmoUnit:degree_(angle)", values: [{ validTime: "2026-12-22T21:00:00+00:00/P2D", value: 45 }] },
  };
  it("goes hour by hour and finds the strongest", () => {
    const h = windHours(grid, NOW);
    expect(h[0]).toEqual({ at: "2026-12-22T23:00:00.000Z", mph: 10, gustMph: null, from: "NE" });
    expect(h).toHaveLength(24);
    expect(buildWind([], grid, NOW).peak).toMatchObject({ at: "2026-12-23T06:00:00.000Z", mph: 20, gustMph: 40 });
  });
  it("is never passed off as a reading", () => {
    const w = buildWind([], grid, NOW);
    expect(w.now).toBeNull();
    const f = windFacts(w, NOW);
    expect(f.measuredNow).toMatch(/No airport/);
    expect(f.forecastAtTheSite.strongestNext24Hours).toEqual({ at: "9:00 PM", day: "Tuesday", wind: "20 mph, gusts up to 40", blowingFrom: "NE" });
    expect(buildWind([], null, NOW)).toMatchObject({ hours: [], peak: null });
  });
  it("knows its compass", () => expect([0, 359, 90, 225, -45].map(compass)).toEqual(["N", "N", "E", "SW", "NW"]));
});
