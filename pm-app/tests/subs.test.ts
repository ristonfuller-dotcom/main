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
    expect(l).toEqual({ contract: 15000, billed: 6000, approved: 5000, paid: 3000, waiting: 1000, unpaid: 3000, remaining: 9000, retainageHeld: 0 });
  });

  it("counts retainage held until it's released, and a release isn't new billing", () => {
    const inv = [
      { amount: 4000, status: "paid" as const, retainage_held: 400 },
      { amount: 4000, status: "approved" as const, retainage_held: 400 },
    ];
    const before = ledger([{ amount: 8000 }], inv);
    expect(before).toMatchObject({ billed: 8000, paid: 3600, remaining: 0, retainageHeld: 800 });
    const after = ledger([{ amount: 8000 }], [...inv, { amount: 800, status: "paid" as const, is_retainage_release: true }]);
    expect(after).toMatchObject({ billed: 8000, paid: 4400, remaining: 0, retainageHeld: 0 });
  });
});
