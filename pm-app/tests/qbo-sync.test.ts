// The QuickBooks sync must never send twice or count a payment twice because a read or save failed.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sub-emails", () => ({ emailInvoiceStatus: vi.fn() }));
vi.mock("@/lib/qbo", () => ({ billPayload: () => ({}), invoicePayload: () => ({}), qboClient: vi.fn(), qboConfig: vi.fn() }));

import { autoSendBills, gatherBills, pullPaymentsFromQuickBooks, sentToQuickBooks } from "@/lib/qbo-sync";
import { qboClient, qboConfig } from "@/lib/qbo";

type Res = { data: unknown[] | null; error: { message: string } | null };
/** A stand-in for the database: each table answers with a fixed result and records inserts. */
function fakeDb(tables: Record<string, Res>, inserts: unknown[] = []) {
  return {
    rpc: async () => ({ data: { connected: false, left_out_job_ids: [], test_job_ids: [], test_sub_ids: [] }, error: null }),
    from(table: string) {
      const res = tables[table] ?? { data: [], error: null };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "update"]) q[m] = () => q;
      q.insert = (row: unknown) => {
        inserts.push(row);
        return Promise.resolve({ error: null });
      };
      q.then = (ok: (r: Res) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(res).then(ok, bad);
      return q;
    },
  } as never;
}

describe("QuickBooks sync safety", () => {
  it("stops instead of resending everything when it can't read what was already sent", async () => {
    const db = fakeDb({
      qbo_links: { data: null, error: { message: "timeout" } },
      sub_invoices: { data: [{ id: "a", status: "approved", amount: 100 }], error: null },
    });
    await expect(gatherBills(db, true)).rejects.toThrow(/already sent to QuickBooks/);
  });

  it("leaves a paid bill unpaid here when QuickBooks won't give the payment details", async () => {
    const db = fakeDb({
      qbo_links: { data: [{ entity: "sub_invoice", local_id: "b1", qbo_id: "9" }], error: null },
      sub_invoices: { data: [{ id: "b1", sub_id: "s1", invoice_date: "2026-12-01" }], error: null },
    });
    const qb = {
      balances: async () => new Map([["9", { total: 500, balance: 0 }]]),
      query: async () => {
        throw new Error("QuickBooks is down");
      },
    };
    await expect(pullPaymentsFromQuickBooks(db, qb as never)).rejects.toThrow(/QuickBooks is down/);
  });
});

describe("QuickBooks never makes the same thing twice", () => {
  it("uses the same request id for the same bill every time, and different ids otherwise", async () => {
    const { qboRequestId } = await import("@/lib/qbo-sync");
    expect(qboRequestId("sub_invoice", "a")).toBe(qboRequestId("sub_invoice", "a"));
    expect(qboRequestId("sub_invoice", "a")).not.toBe(qboRequestId("client_invoice", "a"));
    expect(qboRequestId("sub_invoice", "a")).toHaveLength(36);
  });

  it("doesn't send a bill whose sub can't be found to a made-up vendor", async () => {
    const db = fakeDb({
      qbo_links: { data: [], error: null },
      sub_invoices: { data: [{ id: "a", sub_id: "gone", project_id: "p1", amount: 100, invoice_date: "2026-12-01" }], error: null },
      subs: { data: [], error: null },
      projects: { data: [{ id: "p1", name: "Harbor View" }], error: null },
    });
    const [bill] = await gatherBills(db, true);
    expect(bill.unresolved).toBe(true);
  });

  it("refuses to build bills when the subs list can't be read", async () => {
    const db = fakeDb({ subs: { data: null, error: { message: "down" } } });
    await expect(gatherBills(db, true)).rejects.toThrow(/subs/);
  });

  it("hands the payment total to the database, which records only the new money", async () => {
    const calls: unknown[] = [];
    const db = fakeDb({
      qbo_links: { data: [{ entity: "client_invoice", local_id: "inv1", qbo_id: "77" }], error: null },
      client_invoices: { data: [{ id: "inv1" }], error: null },
    }) as unknown as { rpc: unknown };
    db.rpc = (fn: string, args: unknown) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: 0, error: null });
    };
    const qb = { balances: async () => new Map([["77", { total: 1000, balance: 250 }]]) };
    const r = await pullPaymentsFromQuickBooks(db as never, qb as never);
    expect(calls).toEqual([["record_qbo_payment", expect.objectContaining({ p_invoice: "inv1", p_paid_total: 750 })]]);
    expect(r).toEqual({ bills: 0, invoices: 0, errors: [] });
  });
});

describe("Sending a bill when it's approved", () => {
  const world = (on: boolean, skip: { left_out_job_ids?: string[]; test_job_ids?: string[]; test_sub_ids?: string[] } = {}) => {
    const posts: string[] = [];
    const accounts: (string | null)[] = [];
    const links: Record<string, unknown>[] = [];
    const inv = (id: string) => ({ id, sub_id: "s1", project_id: "p1", amount: 100, invoice_date: "2026-12-01", status: "approved" });
    const db = fakeDb({
      sub_invoices: { data: [inv("a"), inv("older")], error: null },
      subs: { data: [{ id: "s1", name: "Example Electric", trade: "Electrical" }], error: null },
      projects: { data: [{ id: "p1", name: "Example job" }], error: null },
    }) as unknown as { from: (t: string) => Record<string, unknown>; rpc?: unknown };
    const from = db.from.bind(db);
    db.from = (t) => Object.assign(from(t), { upsert: (row: Record<string, unknown>) => (links.push(row), Promise.resolve({ error: null })) });
    db.rpc = async () => ({ data: { connected: true, auto_send_bills: on, left_out_job_ids: [], test_job_ids: [], test_sub_ids: [], ...skip } });
    vi.mocked(qboConfig).mockReturnValue({ sandbox: false } as never);
    vi.mocked(qboClient).mockResolvedValue({
      conn: { expense_account: "Subs" },
      billAccount: async (t: string | null) => (accounts.push(t), "7"),
      findOrCreate: async () => "1",
      locationFor: async () => "31",
      findOrCreateJob: async () => "2",
      call: async (_m: string, path: string) => (posts.push(path), { Bill: { Id: "55" } }),
    } as never);
    return { db: db as never, posts, links, accounts };
  };

  it("sends only the bill just approved, and only when it's turned on", async () => {
    const off = world(false);
    expect(await autoSendBills(off.db, ["a"], true)).toBeNull();
    expect(off.posts).toEqual([]);
    const on = world(true);
    expect(await autoSendBills(on.db, ["a"], true)).toEqual({ ok: true, note: "Sent to QuickBooks." });
    expect(on.posts).toEqual(["/bill"]);
    expect(on.accounts).toEqual(["Electrical"]);
    expect(on.links).toMatchObject([{ local_id: "a", qbo_id: "55" }]);
  });

  it("sends a split bill as one line per trade, each less its share of the retainage", async () => {
    const w = world(true);
    const db = w.db as unknown as { from: (t: string) => unknown };
    const from = db.from;
    const split = [{ account: "Framing", category: "Framing", amount: 60, held: 6 }, { account: "Siding", category: "Siding", amount: 40, held: 4 }];
    const row = { id: "a", sub_id: "s1", project_id: "p1", amount: 100, retainage_held: 10, invoice_date: "2026-12-01", status: "approved", split };
    db.from = (t) => (t === "sub_invoices" ? (fakeDb({ sub_invoices: { data: [row], error: null } }) as unknown as typeof db).from(t) : from(t));
    const [bill] = await gatherBills(w.db, true);
    expect(bill).toMatchObject({ amount: 90, lines: [{ tradeAccount: "Framing", amount: 54 }, { tradeAccount: "Siding", amount: 36 }] });
    await autoSendBills(w.db, ["a"], true);
    expect(w.accounts).toEqual(["Framing", "Siding"]);
  });

  it("doesn't send a bill, or make its sub, when its Location can't be set", async () => {
    const w = world(true);
    const made: string[] = [];
    vi.mocked(qboClient).mockResolvedValue({
      locationFor: async () => Promise.reject(new Error("Location tracking is off in QuickBooks")),
      findOrCreate: async (_e: string, name: string) => (made.push(name), "1"),
      call: async (_m: string, path: string) => (w.posts.push(path), { Bill: { Id: "55" } }),
    } as never);
    expect(await autoSendBills(w.db, ["a"], true)).toMatchObject({ ok: false, note: expect.stringMatching(/Location tracking is off/) });
    expect([...w.posts, ...made]).toEqual([]);
    expect(w.links).toMatchObject([{ local_id: "a", qbo_id: null }]);
  });

  it("sends every job except tests and any the owner left out", async () => {
    expect(await gatherBills(world(true, { left_out_job_ids: ["other"], test_job_ids: ["t"], test_sub_ids: ["x"] }).db, true)).toHaveLength(2);
    for (const skip of [{ left_out_job_ids: ["p1"] }, { test_job_ids: ["p1"] }, { test_sub_ids: ["s1"] }]) {
      const w = world(true, skip);
      expect(await gatherBills(w.db, true)).toEqual([]);
      expect((await autoSendBills(w.db, ["a"], true))?.note).toMatch(/it's a test, or its job is left out/);
      expect(w.posts).toEqual([]);
    }
  });

  it("sends nothing when it can't read what to leave out", async () => {
    const w = world(true) as unknown as { db: { rpc: unknown } };
    for (const res of [{ data: null, error: { message: "timeout" } }, { data: { connected: true }, error: null }]) {
      w.db.rpc = async () => res;
      await expect(gatherBills(w.db as never, true)).rejects.toThrow(/leave out/);
    }
  });

  it("sends nothing to a practice company or for crew", async () => {
    const w = world(true);
    expect((await autoSendBills(w.db, ["a"], false))?.note).toMatch(/owner/);
    vi.mocked(qboConfig).mockReturnValue({ sandbox: true } as never);
    expect(await autoSendBills(w.db, ["a"], true)).toBeNull();
    expect(w.posts).toEqual([]);
  });

  it("never throws when QuickBooks is down, so the approval still finishes", async () => {
    const w = world(true);
    vi.mocked(qboClient).mockRejectedValue(new Error("QuickBooks is down."));
    expect(await autoSendBills(w.db, ["a"], true)).toMatchObject({ ok: false, note: expect.stringMatching(/Approved, but/) });
  });
});

describe("Rejecting a bill that already went to QuickBooks", () => {
  it("says to delete it there, and stays quiet when it never went", async () => {
    const db = (res: Res) => fakeDb({ qbo_links: res });
    expect(await sentToQuickBooks(db({ data: [{ qbo_id: "55" }], error: null }), "a")).toMatch(/Delete it there/);
    expect(await sentToQuickBooks(db({ data: [{ qbo_id: null }], error: null }), "a")).toBeNull();
    expect(await sentToQuickBooks(db({ data: [], error: null }), "a")).toBeNull();
    expect(await sentToQuickBooks(db({ data: null, error: { message: "timeout" } }), "a")).toMatch(/Couldn't check/);
  });
});
