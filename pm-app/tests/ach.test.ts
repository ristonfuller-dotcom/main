import { describe, expect, it } from "vitest";
import { achArrivesBy, addBusinessDays, paidRef, paymentFromQbo, paymentsByBill, paysByAch, resolvePaidMethod } from "../src/lib/ach";

const ready = { pay_method: "ach" as const, ach_status: "ready" as const };
const invited = { pay_method: "ach" as const, ach_status: "invited" as const };
const check = { pay_method: "check" as const, ach_status: "none" as const };

describe("direct deposit (ACH)", () => {
  it("only pays by ACH once the bank is in QuickBooks", () => {
    expect(paysByAch(ready)).toBe(true);
    expect(paysByAch(invited)).toBe(false);
    expect(paysByAch(check)).toBe(false);
    expect(paysByAch(null)).toBe(false);
  });

  it("uses the sub's usual way unless staff picked one", () => {
    expect(resolvePaidMethod("", ready)).toBe("ach");
    expect(resolvePaidMethod(null, invited)).toBe("check");
    expect(resolvePaidMethod("check", ready)).toBe("check");
    expect(resolvePaidMethod("ach", check)).toBe("ach");
  });

  it("labels ACH payments for statements and waivers", () => {
    expect(paidRef("ach", "")).toBe("ACH");
    expect(paidRef("ach", "TR-55")).toBe("ACH TR-55");
    expect(paidRef("ach", "ach 12")).toBe("ach 12");
    expect(paidRef("check", "1042")).toBe("1042");
    expect(paidRef("check", " ")).toBeNull();
  });

  it("counts business days, skipping weekends", () => {
    expect(addBusinessDays("2026-12-18", 1)).toBe("2026-12-21"); // Fri -> Mon
    expect(achArrivesBy("2026-12-21")).toBe("2026-12-28"); // Mon + 5
    expect(achArrivesBy("2026-12-19")).toBe("2026-12-25"); // Sat + 5
  });

  it("matches QuickBooks payments to bills, latest wins", () => {
    const m = paymentsByBill([
      { Id: "1", TxnDate: "2026-12-01", Line: [{ LinkedTxn: [{ TxnId: "b1", TxnType: "Bill" }] }] },
      { Id: "2", TxnDate: "2026-12-10", Line: [{ LinkedTxn: [{ TxnId: "b1", TxnType: "Bill" }, { TxnId: "b2", TxnType: "Bill" }] }] },
      { Id: "3", TxnDate: "2026-12-11", Line: [{ LinkedTxn: [{ TxnId: "b3", TxnType: "VendorCredit" }] }] },
    ]);
    expect(m.get("b1")?.Id).toBe("2");
    expect(m.get("b2")?.Id).toBe("2");
    expect(m.has("b3")).toBe(false);
  });

  it("reads a QuickBooks payment as a check or direct deposit", () => {
    expect(paymentFromQbo({ Id: "1", TxnDate: "2026-12-10", DocNumber: "1042", PayType: "Check" }, check, "2026-12-19")).toEqual({
      paid_date: "2026-12-10",
      paid_method: "check",
      paid_ref: "1042",
    });
    expect(paymentFromQbo({ Id: "1", TxnDate: "2026-12-10", PayType: "Check" }, ready, "2026-12-19")).toEqual({
      paid_date: "2026-12-10",
      paid_method: "ach",
      paid_ref: "ACH",
    });
    // A real check # wins even for a direct deposit sub (paid by check this once).
    expect(paymentFromQbo({ Id: "1", TxnDate: "2026-12-10", DocNumber: "1043", PayType: "Check" }, ready, "2026-12-19").paid_method).toBe("check");
    // No payment found: today, and the sub's usual way.
    expect(paymentFromQbo(undefined, ready, "2026-12-19")).toEqual({ paid_date: "2026-12-19", paid_method: "ach", paid_ref: "ACH" });
  });
});
