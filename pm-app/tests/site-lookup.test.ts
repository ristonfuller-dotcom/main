import { describe, expect, it, vi } from "vitest";
import { answersFromLot, excavationLines, readSite, siteCautions, utilityHints, utilityLines, type LotReport } from "@/lib/site";
import { addressStart, findLots, gridInside, inside, lookUpLot, slopeOf, type Get, type Rings } from "@/lib/site-lookup";

vi.spyOn(console, "warn").mockImplementation(() => {}); // the maps that are down on purpose

// A made-up lot: 0.004 of a degree east to west, 0.002 north to south, with a corner at 150 W, 61 N.
const box = (x0: number, y0: number, x1: number, y1: number): Rings => [[[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]];
const LOT = box(-150, 61, -149.996, 61.002);
const EAST_QUARTER = box(-149.997, 60.9, -149.9, 61.1);
const WEST_REST = box(-150.1, 60.9, -149.997, 61.1);

const soil = (MUNAME: string, o: Record<string, string> = {}) => ({ MUNAME, HYDRICSOIL: "15 % or less", GRAVLSOILS: "85 % or more", BUILDSITES: "Slightly limiting", DRAINFIELD: "Moderately limiting", ...o });

type Reply = { attributes: Record<string, unknown>; geometry?: { rings: Rings } }[];
const MAPS: Record<string, Reply | "down"> = {
  "Cadastral_Parcels/FeatureServer/0": [{ attributes: { ACCOUNT: "50001B01L001", LEGAL: "EXAMPLE ACRES BLOCK 1 LOT 1", TAXACRE: 11.63, ACRES: 12 }, geometry: { rings: LOT } }],
  "Environment_Soils/MapServer/0": [
    { attributes: soil("EXAMPLE PEAT", { HYDRICSOIL: "85 % or more", GRAVLSOILS: "15 % or less", BUILDSITES: "Severely limiting" }), geometry: { rings: EAST_QUARTER } },
    { attributes: soil("EXAMPLE SILT LOAM, UNDULATING"), geometry: { rings: WEST_REST } },
  ],
  "Environment_Wetlands_CookInlet/FeatureServer/0": [{ attributes: { GeoComp: "Depression" }, geometry: { rings: EAST_QUARTER } }],
  "Hazards_FloodZone/FeatureServer/0": [],
  "CDO_Utilities/MapServer/90": [{ attributes: { UtilityName: "Matanuska Electric Association, Inc." } }],
  "CDO_Utilities/MapServer/91": [],
  "CDO_Utilities/MapServer/92": [{ attributes: { UtilityName: "Example Community Sewer" } }],
  "CDO_Utilities/MapServer/93": [{ attributes: { UtilityName: "ENSTAR Natural Gas Company" } }],
};

/** Stands in for the public maps. Ground rises 8 ft for every 100 ft going east. */
function maps(over: Record<string, Reply | "down"> = {}) {
  const asked: { url: string; params: URLSearchParams }[] = [];
  const get: Get = async (url, init) => {
    const u = new URL(url);
    const params = init?.body instanceof URLSearchParams ? init.body : u.searchParams;
    asked.push({ url, params });
    if (u.host === "epqs.nationalmap.gov") {
      if (over.elevation) return new Response("busy", { status: 504 });
      if (over.blank && Number(params.get("x")) < -149.998) return Response.json({ value: null });
      const feetEast = (Number(params.get("x")) + 150) * 365_600 * Math.cos((Number(params.get("y")) * Math.PI) / 180);
      return Response.json({ value: String(100 + 0.08 * feetEast) });
    }
    const layer = /([A-Za-z_]+\/(?:Map|Feature)Server\/\d+)\/query/.exec(u.pathname)![1];
    const reply = { ...MAPS, ...over }[layer];
    // These servers say 200 and put the error inside.
    return Response.json(reply === "down" ? { error: { code: 400, message: "Failed to execute query." } } : { features: reply ?? [] });
  };
  return { get, asked };
}

const report = (o: Partial<LotReport> = {}): LotReport => ({
  account: "50001B01L001",
  address: "100 E Example Rd, Exampletown",
  legal: "",
  acres: 2,
  slopePct: 1,
  fallFt: 2,
  soils: [],
  wetlandPct: 0,
  floodPct: 0,
  floodZone: "",
  power: [],
  gas: [],
  water: [],
  sewer: [],
  checkedOn: "2026-12-27",
  ...o,
});

describe("finding the lot", () => {
  it("matches how the borough writes addresses", () => {
    expect(addressStart("1234 South Example Drive, Exampletown, AK 99999")).toBe("1234 S EXAMPLE");
    expect(addressStart("100 e example mountain way")).toBe("100 E EXAMPLE MOUNTAIN");
    expect(addressStart("55 The Loop")).toBe("55 THE");
    expect(addressStart("55 Loop")).toBe("55 LOOP");
  });

  it("asks once for an exact start, then for the name with any direction, and lists each lot once", async () => {
    const seen: string[] = [];
    const get: Get = async (url) => {
      const where = new URL(url).searchParams.get("where")!;
      seen.push(where);
      const a = (ADDRESS: string, ACCOUNT: string) => ({ attributes: { ADDRESS, ACCOUNT, COMMUNITY: "EXAMPLETOWN" } });
      return Response.json({ features: where.includes("'100 EXAMPLE%'") ? [] : [a("100 N Example Rd #1", "1A"), a("100 N Example Rd #2", "1A"), a("100 S Example Rd", "2B")] });
    };
    expect(await findLots("100 Example Rd", get)).toEqual([
      { account: "1A", label: "100 N Example Rd #1, Exampletown" },
      { account: "2B", label: "100 S Example Rd, Exampletown" },
    ]);
    expect(seen).toEqual(["UPPER(ADDRESS) LIKE '100 EXAMPLE%'", "UPPER(ADDRESS) LIKE '100 %EXAMPLE%'"]);
  });

  it("can't be talked into a different query", async () => {
    let where = "";
    const get: Get = async (url) => {
      where = new URL(url).searchParams.get("where")!;
      return Response.json({ features: [{ attributes: { ADDRESS: "1", ACCOUNT: "1" } }] });
    };
    await findLots("100 O'Example%' OR 1=1 --", get);
    expect(where).toBe("UPPER(ADDRESS) LIKE '100 O''EXAMPLE ''  OR 1 1 --%'".replace(/ {2}/g, " "));
    await expect(lookUpLot("1' OR '1'='1", "", get)).rejects.toThrow("tax account number");
  });

  it("takes a tax account number, and asks for a street when there's no number", async () => {
    const { get, asked } = maps();
    expect(await findLots("50001b01l001", get)).toEqual([{ account: "50001B01L001", label: "EXAMPLE ACRES BLOCK 1 LOT 1" }]);
    expect(asked[0].params.get("where")).toContain("ACCOUNT='50001B01L001'");
    await expect(findLots("Example Road", get)).rejects.toThrow("street number");
  });

  it("says so when the borough's map is down", async () => {
    await expect(findLots("100 Example Rd", async () => new Response("", { status: 503 }))).rejects.toThrow("didn't answer");
    await expect(lookUpLot("50001B01L001", "", maps({ "Cadastral_Parcels/FeatureServer/0": "down" }).get)).rejects.toThrow("didn't answer");
  });
});

describe("what the maps say about a lot", () => {
  it("reads size, slope, soil, wetlands, flood zone and who serves it", async () => {
    const { get, asked } = maps();
    const lot = await lookUpLot("50001B01L001", "100 E Example Rd, Exampletown", get);
    expect(lot).toMatchObject({ acres: 11.63, address: "100 E Example Rd, Exampletown", wetlandPct: 25, floodPct: 0, floodZone: "" });
    expect(lot.slopePct).toBeCloseTo(8, 0);
    expect(lot.fallFt).toBeGreaterThan(50);
    expect(lot.soils).toEqual([
      { name: "Example silt loam, undulating", share: 75, gravel: "85% or more", wet: "15% or less", building: "Slight", septic: "Moderate" },
      { name: "Example peat", share: 25, gravel: "15% or less", wet: "85% or more", building: "Severe", septic: "Moderate" },
    ]);
    expect([lot.power, lot.gas, lot.water, lot.sewer]).toEqual([["Matanuska Electric Association"], ["ENSTAR Natural Gas Company"], [], ["Example Community Sewer"]]);
    // The parcel layer also has owners' names and mailing addresses.
    expect(asked.map((a) => a.params.get("outFields") ?? "").join()).not.toMatch(/OWN|MAIL|NAME1|\*/i);
  });

  it("keeps going when a map is down, and never calls that none", async () => {
    const lot = await lookUpLot("50001B01L001", "", maps({ "Environment_Wetlands_CookInlet/FeatureServer/0": "down", "CDO_Utilities/MapServer/91": "down", elevation: "down" }).get);
    expect([lot.wetlandPct, lot.water, lot.slopePct]).toEqual([null, null, null]);
    expect(lot.floodPct).toBe(0);
    const said = Object.fromEntries([...excavationLines(lot), ...utilityLines(lot)].map((l) => [l.label, l.text]));
    for (const k of ["Slope", "Wetlands", "Water"]) expect(said[k]).toMatch(/didn't answer/);
    expect(answersFromLot(lot).map((a) => a.key)).not.toContain("water");
  });

  it("doesn't count overlapping wetlands twice, and keeps a hole in a lot out", async () => {
    const twice = [EAST_QUARTER, EAST_QUARTER].map((rings) => ({ attributes: {}, geometry: { rings } }));
    expect((await lookUpLot("50001B01L001", "", maps({ "Environment_Wetlands_CookInlet/FeatureServer/0": twice }).get)).wetlandPct).toBe(25);
    const donut = [...box(0, 0, 3, 3), ...box(1, 1, 2, 2)];
    expect([inside([0.5, 0.5], donut), inside([1.5, 1.5], donut)]).toEqual([true, false]);
    expect(gridInside(donut, 3)).toHaveLength(8);
  });

  it("skips a spot with no ground height instead of calling it sea level", async () => {
    const lot = await lookUpLot("50001B01L001", "", maps({ blank: [] }).get);
    expect(lot.slopePct).toBeCloseTo(8, 0);
    expect(lot.fallFt).toBeLessThan(120);
  });

  it("still counts a flood zone that only clips the lot's edge", async () => {
    const sliver = [{ attributes: { FLD_ZONE: "AE" }, geometry: { rings: box(-150, 61, -149.99999, 61.002) } }];
    const lot = await lookUpLot("50001B01L001", "", maps({ "Hazards_FloodZone/FeatureServer/0": sliver }).get);
    expect(lot).toMatchObject({ floodPct: 0.1, floodZone: "AE" });
    expect(excavationLines(lot).find((l) => l.label === "Flood zone")!.text).toBe("Zone AE on less than 1% of the lot");
  });

  it("needs enough ground heights before it gives a slope", () => {
    const at = (x: number, y: number, ft: number) => ({ at: [-150 + x / 1000, 61 + y / 1000] as [number, number], ft });
    expect(slopeOf([at(0, 0, 1), at(1, 0, 1), at(0, 1, 1)])).toBeNull();
    expect(slopeOf([at(0, 0, 1), at(1, 0, 2), at(2, 0, 3), at(3, 0, 4)])).toBeNull();
    expect(slopeOf([at(0, 0, 50), at(1, 0, 50), at(0, 1, 50), at(1, 1, 50)])).toEqual({ slopePct: 0, fallFt: 0 });
  });
});

describe("using it on the questionnaire", () => {
  it("answers well and septic only when nobody serves the lot", () => {
    expect(answersFromLot(report()).map((a) => [a.key, a.value])).toEqual([["lot_size", "2"], ["lot_unit", "Acres"], ["water", "Well"], ["sewer", "Septic"]]);
    // A city's area doesn't mean there's a main at the lot, and "City" would take the well and septic out of the price.
    const city = report({ water: ["City of Exampletown"], sewer: ["City of Exampletown"] });
    expect(answersFromLot(city).map((a) => a.key)).toEqual(["lot_size", "lot_unit"]);
    expect(utilityHints(city).map((h) => h.key)).toEqual(["water", "sewer"]);
    expect(utilityHints(report())).toEqual([]);
  });

  it("warns about what past jobs can't price", () => {
    expect(siteCautions({ lot: report() }, {})).toEqual([]);
    const bad = report({ slopePct: 12.4, wetlandPct: 0.4, floodPct: 30, soils: [{ name: "Example peat", share: 100, gravel: "15% or less", wet: "85% or more", building: "Severe", septic: "Severe" }], power: ["Example Electric"] });
    const said = siteCautions({ lot: bad }, {}).join(" ");
    for (const w of ["less than 1% of the lot", "About 30% of the lot is in a 100-year flood zone", "slopes about 12%", "severe limits for building", "drain field", "hauling it in", "long line"]) expect(said).toContain(w);
    expect(siteCautions({ lot: bad }, { sewer: "City or community" }).join(" ")).not.toContain("drain field");
  });

  it("saves and reads back the same, and drops anything it doesn't know", () => {
    const site = { lot: report({ soils: [{ name: "Example peat", share: 60, gravel: "Not rated", wet: "Not rated", building: "Severe", septic: "Severe" }], water: null }), sitework: [{ item: "New asphalt", quantity: "9,000 SF", sheet: "Sheet C1" }] };
    expect(readSite(JSON.stringify(site))).toEqual(site);
    for (const junk of [undefined, 5, "", "{", "[]", "null", JSON.stringify({ lot: "x", sitework: [{ item: "Fill" }] }), "x".repeat(30_000)]) expect(readSite(junk)).toEqual({});
    expect(readSite(JSON.stringify({ lot: { account: "1", acres: -4, wetlandPct: 900, water: "yes" } })).lot).toMatchObject({ acres: null, wetlandPct: null, water: null });
  });
});
