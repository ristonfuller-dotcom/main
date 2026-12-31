// Reading a sub's typed invoice and splitting it by trade. Every name and amount here is made up.
import { describe, expect, it } from "vitest";
import { readBill, suggestSplit } from "@/lib/bill-reader";
import { nextNumber } from "@/lib/sub-invoice";
// @ts-expect-error plain script, no types
import { sampleInvoice } from "../scripts/sample-invoice.mjs";

const read = (rows: unknown[]) => readBill(sampleInvoice(rows));
const amounts = (s: ReturnType<typeof suggestSplit>) => s.split?.map((p) => [p.account, p.amount]);
const base = { contractTrades: ["Plumbing"], earlier: [] };

const october = [["Plumbing rough-in", "$4,000.00"], ["Heat and vent", "$6,000.00"], ["Change Order 1", "$0.00"], ["Subtotal", "$10,000.00"], ["Amount Due", "$10,000.00"]];
// The same invoice later: it lists the whole job, less what was paid.
const december = [
  ["Plumbing rough-in", "$8,000.00"], ["Heat and vent", "$12,000.00"],
  ["Changes from original scope", "$1,000.00"], "Moved a toilet and added a heat zone",
  ["Change Order 2", "$500.00"], "PRICE PENDING. Extra boiler piping and shower",
  "Exclusions: painting, electrical and roofing",
  ["Subtotal", "$21,500.00"], ["Job Total", "$21,500.00"], ["Oct 9 Payment", "$10,000.00"], ["Amount Due", "$11,500.00"],
];

describe("reading a sub's invoice", () => {
  it("finds the lines, the total and what's due", async () => {
    const r = (await read(december))!;
    expect([r.total, r.due]).toEqual([21500, 11500]);
    expect(r.items.map((i) => i.amount)).toEqual([8000, 12000, 1000, 500]);
    expect(r.items[3].detail).not.toMatch(/roofing/);
  });
  it("gives up when the lines don't add up, or there's no text", async () => {
    expect(await read([["Plumbing", "$4,000.00"], ["Heating", "$500.00"], ["Total", "$5,000.00"]])).toBeNull();
    expect(await read(["Nothing priced here"])).toBeNull();
    expect(await readBill(new TextEncoder().encode("a photo"))).toBeNull();
  });
});

describe("splitting it by trade", () => {
  it("splits a bill whose lines name their trades", async () => {
    const s = suggestSplit({ ...base, amount: 10000, reading: await read(october) });
    expect(amounts(s)).toEqual([["Plumbing", 4000], ["Mechanical", 6000]]);
    expect(s.note).toEqual({ from: "pdf", check: [] });
  });
  it("takes earlier bills off a later one, and points out the changes", async () => {
    const reading = await read(december);
    const first = suggestSplit({ ...base, amount: 10000, reading: await read(october) });
    const s = suggestSplit({ ...base, amount: 11500, reading, earlier: [{ amount: 10000, split: first.split }] });
    // 1,500 of changes shared 8 to 12, less the first bill.
    expect(amounts(s)).toEqual([["Plumbing", 4600], ["Mechanical", 6900]]);
    expect(s.note!.check[0]).toMatch(/Change Order 2 \$500\.00 \(marked "price pending"\).*Make sure you agreed/);
    expect(s.note!.check[1]).toMatch(/Plumbing \$600\.00, Mechanical \$900\.00/);
    expect(s.note!.check).toHaveLength(2);
    // Earlier bill never split: shared by the whole job, and it says so.
    const unsure = suggestSplit({ ...base, amount: 11500, reading, earlier: [{ amount: 10000, split: null }] });
    expect(amounts(unsure)).toEqual([["Plumbing", 4600], ["Mechanical", 6900]]);
    expect(unsure.note!.check.join()).toMatch(/aren't all here/);
  });
  it("leaves it alone and says so when the amount entered isn't on the invoice", async () => {
    const s = suggestSplit({ ...base, amount: 9000, reading: await read(october) });
    expect(s.split).toBeNull();
    expect(s.note!.check.join()).toMatch(/\$10,000\.00 is due, but this bill was entered as \$9,000\.00/);
  });
  it("doesn't bother anyone about a bill for one trade", async () => {
    const one = await read([["Plumbing rough-in", "$900.00"], ["Total", "$900.00"]]);
    expect(suggestSplit({ ...base, amount: 900, reading: one })).toEqual({ split: null, note: null, extraAccount: null });
    expect(suggestSplit({ ...base, amount: 900, reading: null })).toEqual({ split: null, note: null, extraAccount: null });
    // On a contract for two trades, it still has to land on the right one.
    expect(amounts(suggestSplit({ ...base, contractTrades: ["Mechanical", "Plumbing"], amount: 900, reading: one }))).toEqual([["Plumbing", 900]]);
  });
  it("uses the contract's prices for a photo, always for the office to check", () => {
    const prices = [{ account: "Framing", price: 600, left: 200 }, { account: "Siding", price: 400, left: 200 }];
    const bill = { amount: 100, reading: null, contractTrades: ["Framing", "Siding"], prices, earlier: [] };
    const s = suggestSplit(bill);
    expect(amounts(s)).toEqual([["Framing", 50], ["Siding", 50]]);
    expect(s.note).toMatchObject({ from: "prices", check: [expect.stringMatching(/couldn't be read/)] });
    expect(amounts(suggestSplit({ ...bill, hint: "Building C siding.jpg" }))).toEqual([["Siding", 100]]);
    // No prices set either: left whole, and it says how to fix that.
    expect(suggestSplit({ ...bill, prices: undefined })).toMatchObject({ split: null, note: { from: null, check: [expect.stringMatching(/Split it by hand/)] } });
  });
});

it("tells a sub who reuses one invoice number what to call the next bill", () => {
  expect(nextNumber("Invoice 41 was already sent.", "41")).toMatch(/call it "41-2"/);
  expect(nextNumber("Invoice 41-2 was already sent.", "41-2")).toMatch(/call it "41-3"/);
  expect(nextNumber("Too much", "41")).toBe("Too much");
});
