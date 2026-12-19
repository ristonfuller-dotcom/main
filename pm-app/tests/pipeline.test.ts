import { describe, expect, it } from "vitest";
import { jobPipeline, pipelineTotals } from "@/lib/pipeline";

const subs = new Map([["s1", "Denali Drywall"], ["s2", "Sparky"]]);

describe("jobPipeline", () => {
  it("walks each trade from bid to paid and says what to do next", () => {
    const rows = jobPipeline(
      "j",
      [
        { id: "a", title: "Drywall", trade: "Drywall", status: "draft" },
        { id: "b", title: "Painting", trade: "Painting", status: "bidding" },
        { id: "c", title: "Roofing", trade: "Roofing", status: "bidding" },
        { id: "d", title: "Electrical", trade: "Electrical", status: "awarded" },
        { id: "e", title: "Plumbing", trade: "Plumbing", status: "awarded" },
      ],
      [{ scope_id: "c", amount: 9000, status: "submitted" }, { scope_id: "c", amount: 8000, status: "submitted" }],
      new Map([["b", 2], ["c", 3]]),
      [
        { id: "k1", scope_id: "d", sub_id: "s2", title: "Electrical", amount: 30000 },
        { id: "k2", scope_id: "e", sub_id: "s1", title: "Plumbing", amount: 10000 },
        { id: "k3", scope_id: null, sub_id: "s1", title: "Cleanup", amount: 500 },
      ],
      [
        { subcontract_id: "k1", amount: 10000, status: "submitted" },
        { subcontract_id: "k2", amount: 10000, status: "paid" },
      ],
      subs,
    );
    expect(rows.map((r) => [r.trade, r.stage, r.next?.label ?? null])).toEqual([
      ["Drywall", "Draft, not sent", "Fill out and send"],
      ["Painting", "Waiting on bids (2 invited)", null],
      ["Roofing", "2 bids in", "Pick a bid"],
      ["Electrical", "Invoice to approve", "Approve"],
      ["Plumbing", "Paid in full", null],
      ["Cleanup", "Awarded, no bills yet", null],
    ]);
    expect(rows[2].price).toBe(8000);
    expect(rows[3].next?.href).toBe("/bills?job=j#approve");
    const t = pipelineTotals(rows);
    expect(t).toMatchObject({ billed: 20000, paid: 10000, todo: 3 });
  });

  it("says when the contract still has to go out or be signed", () => {
    const rows = jobPipeline(
      "j",
      [],
      [],
      new Map(),
      [
        { id: "k1", scope_id: null, sub_id: "s1", title: "Drywall", amount: 9000, sent_at: null, signed_at: null },
        { id: "k2", scope_id: null, sub_id: "s2", title: "Wiring", amount: 9000, sent_at: "2026-12-18T10:00:00Z", signed_at: null },
        { id: "k3", scope_id: null, sub_id: "s2", title: "Old paper one", amount: 500, sent_at: "2026-12-01T10:00:00Z", signed_at: null, sign_required: false },
      ],
      [],
      subs,
    );
    expect(rows.map((r) => [r.trade, r.stage, r.next?.label ?? null])).toEqual([
      ["Drywall", "Contract not sent", "Send contract"],
      ["Wiring", "Waiting for sub to sign", null],
      ["Old paper one", "Awarded, no bills yet", null],
    ]);
    expect(rows[0].next?.href).toBe("/projects/j/contracts/k1");
  });

  it("doesn't offer Pay when the pay checklist holds the bill", () => {
    const contracts = [{ id: "k1", scope_id: null, sub_id: "s1", title: "Drywall", amount: 9000 }];
    const held = jobPipeline("j", [], [], new Map(), contracts, [{ subcontract_id: "k1", amount: 3000, status: "approved", held: true }], subs);
    expect([held[0].stage, held[0].next?.label]).toEqual(["Approved, waiting on sub", "What's missing"]);
    const ready = jobPipeline("j", [], [], new Map(), contracts, [{ subcontract_id: "k1", amount: 3000, status: "approved" }], subs);
    expect([ready[0].stage, ready[0].next?.label]).toEqual(["Approved, to pay", "Pay"]);
  });
});
