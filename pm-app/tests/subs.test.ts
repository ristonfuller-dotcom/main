import { describe, expect, it } from "vitest";
import { ledger } from "@/lib/subs";

describe("sub ledger", () => {
  it("adds up billed, approved, paid and what's left, ignoring rejected", () => {
    const l = ledger(
      [{ amount: 10000 }, { amount: 5000 }],
      [
        { amount: 3000, status: "paid" },
        { amount: 2000, status: "approved" },
        { amount: 1000, status: "submitted" },
        { amount: 9999, status: "rejected" },
      ],
    );
    expect(l).toEqual({ contract: 15000, billed: 6000, approved: 5000, paid: 3000, waiting: 1000, remaining: 9000 });
  });
});
