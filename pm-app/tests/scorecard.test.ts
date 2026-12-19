import { describe, expect, it } from "vitest";
import { benchByTrade, inviteHint, paperworkStatus, rank, scorecards, tradeGroup, type ScorecardData } from "@/lib/scorecard";

const TODAY = "2026-12-19";
const SOON = "2027-01-18";
const good = { insurance_expires: "2027-06-01", workers_comp_expires: "2027-06-01", w9_received: true };

function data(): ScorecardData {
  return {
    subs: [
      { id: "a", name: "Alpha Plumbing", trade: "Plumbing & Heating", ...good },
      { id: "b", name: "Bravo Plumbing", trade: "plumbing", ...good },
      { id: "c", name: "Charlie Electric", trade: "Electrical", insurance_expires: null, workers_comp_exempt: true, w9_received: false },
    ],
    scopes: [
      { id: "s1", project_id: "j1", title: "Plumbing", trade: "Plumbing", status: "awarded", bid_due: "2026-10-01" },
      { id: "s2", project_id: "j2", title: "Plumbing", trade: "Plumbing", status: "awarded", bid_due: "2026-11-01" },
      { id: "s3", project_id: "j3", title: "Plumbing", trade: "Plumbing", status: "bidding", bid_due: "2027-01-10" },
      { id: "s4", project_id: "j1", title: "Electrical", trade: "Electrical", status: "closed", bid_due: null },
    ],
    invites: [
      { scope_id: "s1", sub_id: "a", sent_at: "2026-09-20T18:00:00Z", viewed_at: "2026-09-21T18:00:00Z", response: null },
      { scope_id: "s2", sub_id: "a", sent_at: "2026-10-20T18:00:00Z", viewed_at: null, response: null },
      { scope_id: "s3", sub_id: "a", sent_at: "2026-12-10T18:00:00Z", viewed_at: null, response: null },
      { scope_id: "s1", sub_id: "b", sent_at: "2026-09-20T18:00:00Z", viewed_at: null, response: null },
      { scope_id: "s2", sub_id: "b", sent_at: "2026-10-20T18:00:00Z", viewed_at: null, response: "wont_bid" },
      { scope_id: "s4", sub_id: "c", sent_at: "2026-09-01T18:00:00Z", viewed_at: null, response: null },
      { scope_id: "s1", sub_id: "c", sent_at: null, viewed_at: null, response: null }, // draft, never sent
    ],
    bids: [
      { id: "b1", scope_id: "s1", sub_id: "a", amount: 100000, status: "awarded", submitted_at: "2026-09-24T18:00:00Z" },
      { id: "b2", scope_id: "s1", sub_id: "b", amount: 110000, status: "not_selected", submitted_at: "2026-09-26T18:00:00Z" },
      { id: "b3", scope_id: "s2", sub_id: "a", amount: 50000, status: "awarded", submitted_at: "2026-10-22T18:00:00Z" },
    ],
    contracts: [
      // s1: 100k bid + 5k approved CO = 105k now; billed 108k (3k over).
      { id: "k1", sub_id: "a", scope_id: "s1", project_id: "j1", title: "Plumbing", amount: 105000 },
      // s2: no change.
      { id: "k2", sub_id: "a", scope_id: "s2", project_id: "j2", title: "Plumbing", amount: 50000 },
    ],
    changeOrders: [
      { subcontract_id: "k1", sub_change: 5000, status: "approved" },
      { subcontract_id: "k1", sub_change: 9999, status: "draft" },
    ],
    invoices: [
      { subcontract_id: "k1", sub_id: "a", amount: 60000, status: "paid" },
      { subcontract_id: "k1", sub_id: "a", amount: 48000, status: "approved" },
      { subcontract_id: "k1", sub_id: "a", amount: 7000, status: "rejected" },
      { subcontract_id: "k2", sub_id: "a", amount: 10000, status: "submitted" },
    ],
    tasks: [
      { sub_id: "a", project_id: "j1", name: "Rough-in", start_date: "2026-10-01", end_date: "2026-10-12", baseline_end: "2026-10-10", actual_finish: "2026-10-12", status: "done" },
      { sub_id: "a", project_id: "j1", name: "Finish", start_date: "2026-11-01", end_date: "2026-11-05", baseline_end: "2026-11-05", actual_finish: "2026-11-04", status: "done" },
      { sub_id: "a", project_id: "j2", name: "Rough-in", start_date: "2026-12-01", end_date: "2026-12-10", baseline_end: "2026-12-10", actual_finish: null, status: "in_progress" },
    ],
  };
}

describe("sub scorecard", () => {
  const [a, b, c] = scorecards(data(), TODAY, SOON);

  it("counts invites, bids, no-answers and speed", () => {
    expect(a).toMatchObject({ invited: 3, opened: 1, bids: 2, saidNo: 0, ghosted: 0, openInvites: 1, bidRate: 1, daysToBid: 3 });
    expect(b).toMatchObject({ invited: 2, bids: 1, saidNo: 1, ghosted: 0, bidRate: 0.5 });
    // Invited to a closed package and never answered. The unsent draft invite doesn't count.
    expect(c).toMatchObject({ invited: 1, bids: 0, ghosted: 1, bidRate: 0 });
  });

  it("works out wins and price against the low bid", () => {
    expect(a).toMatchObject({ wins: 2, decidedBids: 2, winRate: 1, compared: 1, lowest: 1 });
    expect(a.vsLow).toBeCloseTo(0);
    expect(b).toMatchObject({ wins: 0, winRate: 0, compared: 1, lowest: 0 });
    expect(b.vsLow).toBeCloseTo(0.1);
  });

  it("compares the final cost to the bid, with change orders and over-billing", () => {
    expect(a.bidTotal).toBe(150000);
    expect(a.currentTotal).toBe(155000);
    expect(a).toMatchObject({ changeOrders: 1, changeOrderTotal: 5000, billed: 118000, billedOver: 3000, invoices: 4, rejectedInvoices: 1 });
    // Final = 108k billed (over the 105k contract) + 50k = 158k on 150k bid.
    expect(a.growth).toBeCloseTo(158000 / 150000 - 1);
    expect(a.contracts[0]).toMatchObject({ bid: 100000, current: 105000, billed: 108000, over: 3000 });
  });

  it("checks finished tasks against the original end date", () => {
    expect(a).toMatchObject({ finishedTasks: 2, onTime: 1, avgDaysLate: 1, lateNow: 1 });
  });

  it("grades from the parts with history, and needs two besides paperwork", () => {
    expect(a.parts.map((p) => p.key)).toEqual(["shows_up", "price", "holds_price", "on_time", "paperwork"]);
    expect(a.score).not.toBeNull();
    expect(a.grade).toMatch(/[A-F]/);
    // Bravo: shows up + price -> graded.
    expect(b.score).not.toBeNull();
    // Charlie: only one invite, nothing else -> not enough history.
    expect(c.score).toBeNull();
    expect(c.grade).toBeNull();
    expect(c.paperwork).toBe("missing");
    expect(rank([c, b, a]).map((s) => s.sub.id)[2]).toBe("c");
  });

  it("groups subs by standard trade and warns on a thin bench", () => {
    expect(tradeGroup("Plumbing & Heating")).toBe("Plumbing");
    expect(tradeGroup("  ")).toBe("No trade set");
    expect(tradeGroup("Snow removal")).toBe("Snow removal");
    const { trades, noSubs } = benchByTrade(scorecards(data(), TODAY, SOON));
    const plumbing = trades.find((t) => t.trade === "Plumbing")!;
    expect(plumbing.subs.map((s) => s.sub.id)).toHaveLength(2);
    expect(plumbing.warning).toMatch(/Only 2 Plumbing subs/);
    expect(noSubs).toContain("Roofing");
    expect(noSubs).not.toContain("Plumbing");
  });

  it("writes a short hint for the invite list", () => {
    expect(inviteHint(a)).toMatch(/Grade [A-F] · bid 2 of 3 · won 2/);
    expect(inviteHint(c)).toMatch(/paperwork missing/);
  });

  it("counts a pulled bid as a no, and skips $0 contracts in final vs bid", () => {
    const d = data();
    d.bids.push({ id: "b9", scope_id: "s2", sub_id: "b", amount: 1, status: "withdrawn", submitted_at: "2026-10-21T18:00:00Z" });
    d.invites.find((i) => i.scope_id === "s2" && i.sub_id === "b")!.response = null;
    d.contracts.push({ id: "k9", sub_id: "a", scope_id: null, project_id: "j3", title: "T&M", amount: 0 });
    d.invoices.push({ subcontract_id: "k9", sub_id: "a", amount: 9000, status: "paid" });
    const [a2, b2] = scorecards(d, TODAY, SOON);
    expect(b2).toMatchObject({ saidNo: 1, ghosted: 0 });
    expect(a2.growth).toBeCloseTo(158000 / 150000 - 1);
  });

  it("reads paperwork as good, expiring or missing", () => {
    expect(paperworkStatus({ id: "x", name: "x", trade: null, ...good }, TODAY, SOON).status).toBe("good");
    expect(paperworkStatus({ id: "x", name: "x", trade: null, ...good, insurance_expires: "2027-01-05" }, TODAY, SOON).status).toBe("expiring");
    expect(paperworkStatus({ id: "x", name: "x", trade: null, ...good, workers_comp_expires: "2026-12-01" }, TODAY, SOON).issues).toEqual(["Workers comp expired"]);
  });
});
