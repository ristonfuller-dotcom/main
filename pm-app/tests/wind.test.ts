// Wind: which station leads, what's thrown out, and that a forecast never passes for a reading.
import { describe, expect, it } from "vitest";
import { buildWind, compass, milesTo, pickReading, readingOf, sourceText, stationsNear, windFacts, windHours, windText, type RawObservation, type RawStation, type Station } from "@/lib/jarvis/wind";

const NOW = new Date("2026-12-22T23:30:00Z"); // 2:30 PM Alaska
const SITE = { name: "Site", lat: 61.58, lon: -149.3 };
const station = (id: string, lat: number, lon: number): RawStation => ({ geometry: { coordinates: [lon, lat] }, properties: { stationIdentifier: id, name: id } });
const at = (min: number) => new Date(NOW.getTime() - min * 60000).toISOString();
const kmh = (value: number | null, qualityControl = "V") => ({ value, unitCode: "wmoUnit:km_h-1", qualityControl });
const ob = (min: number, speed: number | null, gust: number | null = null, qc = "V"): RawObservation => ({ properties: { timestamp: at(min), windSpeed: kmh(speed, qc), windGust: kmh(gust, qc), windDirection: { value: 50 } } });
const st = (id: string, miles: number, airport = true): Station => ({ id, name: id, miles, toward: "E", airport });

describe("stations", () => {
  it("measures from the site, nearest first, and always keeps the airports", () => {
    const homes = Array.from({ length: 12 }, (_, i) => station(`E${1000 + i}`, 61.58 + i / 1000, -149.3));
    const near = stationsNear([...homes, station("PAAQ", 61.59, -149.09), station("PAWS", 61.57, -149.54), station("PANC", 61.17, -150.0)], SITE);
    expect(near).toHaveLength(8);
    expect(near.filter((s) => s.airport).map((s) => s.id)).toEqual(["PAAQ", "PAWS"]); // Anchorage is too far to speak for the site
    expect(near.map((s) => s.miles)).toEqual([...near.map((s) => s.miles)].sort((a, b) => a - b));
    expect(milesTo(SITE, { lat: 61.58, lon: -149.09 })).toMatchObject({ toward: "E" });
    expect(milesTo(SITE, { lat: 62.58, lon: -149.3 }).miles).toBeCloseTo(69.1, 0);
  });
});

describe("readings", () => {
  it("uses the newest usable one and says when it was taken", () => {
    const r = readingOf(st("PAWS", 5), [ob(5, null), ob(25, 32.2, 56.3), ob(85, 48.3, 72.4)], NOW)!;
    expect(r).toMatchObject({ mph: 20, gustMph: 35, from: "NE", peak3hMph: 45, at: at(25) });
    expect(sourceText(r)).toBe("PAWS, 5 mi E, 2:05 PM");
    expect(windText(r)).toBe("NE 20 mph, gusts 35");
  });
  it("leaves out old, failed, impossible and future readings", () => {
    expect(readingOf(st("A", 1), [ob(91, 30)], NOW)).toBeNull();
    expect(readingOf(st("A", 1), [ob(5, 30, null, "X")], NOW)).toBeNull();
    expect(readingOf(st("A", 1), [ob(5, 900)], NOW)).toBeNull();
    expect(readingOf(st("A", 1), [ob(-60, 30)], NOW)).toBeNull();
    expect(readingOf(st("A", 1), [], NOW)).toBeNull();
  });
  it("reads calm as calm, and meters per second as what they are", () => {
    expect(windText(readingOf(st("A", 1), [ob(5, 0)], NOW)!)).toBe("Calm");
    expect(readingOf(st("A", 1), [{ properties: { timestamp: at(5), windSpeed: { value: 10, unitCode: "wmoUnit:m_s-1" } } }], NOW)!.mph).toBe(22);
  });
  it("leads with the nearest airport, not a closer sheltered back yard, and says when airports disagree", () => {
    const yard = readingOf(st("E1", 1, false), [ob(5, 2)], NOW)!;
    const near = readingOf(st("PAWS", 5), [ob(5, 13)], NOW)!;
    const far = readingOf(st("PAAQ", 7), [ob(5, 40, 64)], NOW)!;
    const w = pickReading([far, yard, near]);
    expect(w.now!.id).toBe("PAWS");
    expect(w.others.map((r) => r.id)).toEqual(["E1", "PAAQ"]);
    expect(w.uneven).toBe(true);
    expect(pickReading([yard, near]).uneven).toBe(false);
    expect(pickReading([yard]).now!.id).toBe("E1");
  });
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
    expect(f.measuredNow).toMatch(/No station/);
    expect(f.forecastAtTheSite.strongestNext24Hours).toEqual({ at: "9:00 PM", day: "Tuesday", wind: "NE 20 mph, gusts 40" });
    expect(buildWind([], null, NOW)).toMatchObject({ hours: [], peak: null });
  });
  it("knows its compass", () => expect([0, 359, 90, 225, -45].map(compass)).toEqual(["N", "N", "E", "SW", "NW"]));
});
