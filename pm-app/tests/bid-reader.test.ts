// Reading a sub's typed bid. Every name and amount here is made up.
import { describe, expect, it } from "vitest";
import { readBid } from "@/lib/bid-reader";
// @ts-expect-error plain script, no types
import { sampleInvoice } from "../scripts/sample-invoice.mjs";

const read = async (rows: unknown[]) => (await readBid(sampleInvoice(rows)))!;

describe("reading a sub's bid", () => {
  it("finds the total, not the subtotal, options or hourly rates", async () => {
    const r = await read([
      ["Frame walls and floors", "$24,000.00"], ["Roof trusses set", "$12,000.00"], ["Subtotal", "$36,000.00"], ["Equipment", "$3,500.00"],
      ["Total", "$39,500.00"], ["Alternate 1: build the deck", "$4,200.00"], ["Extra work, per hour", "$95.00"],
    ]);
    expect(r.total).toBe(39500);
    expect(r.leftOut).toEqual(["Alternate 1: build the deck $4,200.00", "Extra work, per hour $95.00"]);
  });
  it("reads a total inside a sentence, or under its name", async () => {
    expect((await read(["We will do the work for the sum of $18,250 complete."])).total).toBe(18250);
    expect((await read(["Base Bid: $18,250", "Total bid price: $19,000"])).total).toBe(19000);
    expect((await read(["TOTAL PRICE", "$7,400.00"])).total).toBe(7400);
    expect((await read(["Plumbing rough and finish, $52,000"])).total).toBe(52000);
  });
  it("leaves the total empty when two disagree or none is there", async () => {
    expect((await read([["Total", "$10,000.00"], ["Total", "$12,000.00"]])).total).toBeNull();
    expect((await read(["Framing $10,000", "Siding $12,000"])).total).toBeNull();
    expect((await read(["Call for a price. 7,400 square feet"])).total).toBeNull();
  });
  it("lists what's left out, and stops where the list stops", async () => {
    const r = await read([
      "Includes: all labor to frame per plans", "Exclusions:", "- Windows and exterior", "doors", "- Crane", "Payment due in 30 days", ["Total", "$39,500.00"],
      "Permits by others.", "Engineering is not included",
    ]);
    expect(r.leftOut).toEqual(["Windows and exterior doors", "Crane", "Permits by others.", "Engineering is not included"]);
    expect((await read(["Excludes: permits, trenching", "Total $500.00"])).leftOut).toEqual(["permits, trenching"]);
  });
  it("says so when there are no typed words, and doesn't choke on a photo", async () => {
    expect(await readBid(new TextEncoder().encode("a photo"))).toBeNull();
  });
});
