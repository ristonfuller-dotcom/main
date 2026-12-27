import { describe, expect, it } from "vitest";
import { fillIn, MAPS, typed, withoutMaps, type Answers, type Found } from "@/lib/fill-in";

const form = (values: Record<string, string> = {}): Answers => ({ values: { lot_unit: "Acres", ...values }, sources: {} });
const from = (key: string, value: string, o: Partial<Found> = {}): Found => ({ key, value, from: "Sheet A1", note: "", sure: true, ...o });
const map = (key: string, value: string) => from(key, value, { from: MAPS });

describe("filling in found answers", () => {
  it("fills blanks and says where each came from", () => {
    const r = fillIn(form(), [from("bedrooms", "2", { note: "Floor plan" })]);
    expect(r.values.bedrooms).toBe("2");
    expect(r.sources.bedrooms).toEqual({ from: "Sheet A1", note: "Floor plan", sure: true, filled: true });
    expect([r.filled, r.differ]).toEqual([1, 0]);
  });

  it("never writes over an answer that's already there, and offers the found one instead", () => {
    const r = fillIn(form({ square_feet: "4,000" }), [from("square_feet", "4200")]);
    expect(r.values.square_feet).toBe("4,000");
    expect(r.sources.square_feet.suggest).toBe("4200");
    expect([r.filled, r.differ]).toEqual([0, 1]);
  });

  it("knows 4,000 and 4000 are the same answer", () => {
    const r = fillIn(form({ square_feet: "4,000", island: "No" }), [from("square_feet", "4000"), from("island", "No")]);
    expect(r.values.square_feet).toBe("4,000");
    expect(r.sources.square_feet.suggest).toBeUndefined();
    expect([r.filled, r.differ]).toEqual([0, 0]);
  });

  it("keeps a typed lot size in its own unit, and offers the found one in that unit", () => {
    const acres = [map("lot_size", "2.5"), map("lot_unit", "Acres")];
    const typedFeet = fillIn(form({ lot_size: "100000", lot_unit: "Square feet" }), acres);
    expect(typedFeet.values).toMatchObject({ lot_size: "100000", lot_unit: "Square feet" });
    expect(typedFeet.sources.lot_size.suggest).toBe("108900");
    const sameLot = fillIn(form({ lot_size: "108,900", lot_unit: "Square feet" }), acres);
    expect(sameLot.sources.lot_size.suggest).toBeUndefined();
    const blank = fillIn(form({ lot_unit: "Square feet" }), acres);
    expect(blank.values).toMatchObject({ lot_size: "2.5", lot_unit: "Acres" });
  });

  it("puts a second plan set's answers with the first one's", () => {
    const first = fillIn(form(), [from("bedrooms", "2")]);
    const second = fillIn(first, [from("water", "Well", { from: "Sheet C1" })]);
    expect(second.values).toMatchObject({ bedrooms: "2", water: "Well" });
    expect(second.sources.bedrooms.from).toBe("Sheet A1");
  });

  it("starts over for another lot, but keeps what a person typed or the plans said", () => {
    let f: Answers = fillIn(form({ driveway: "Paved" }), [from("bedrooms", "2"), map("lot_size", "1.2"), map("lot_unit", "Acres"), map("water", "Well"), map("sewer", "Septic")]);
    f = typed(f, "sewer", "City or community");
    const next = fillIn(withoutMaps(f), [map("lot_size", "3"), map("lot_unit", "Acres")], [{ key: "water", note: "Ask the city." }]);
    expect(next.values).toMatchObject({ lot_size: "3", water: "", sewer: "City or community", bedrooms: "2", driveway: "Paved" });
    expect(next.sources.water).toMatchObject({ hint: true, note: "Ask the city." });
    expect(next.sources.sewer).toBeUndefined();
  });
});
