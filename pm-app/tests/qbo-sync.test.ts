// The QuickBooks sync must never send twice or count a payment twice because a read or save failed.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sub-emails", () => ({ emailInvoiceStatus: vi.fn() }));
vi.mock("@/lib/qbo", () => ({ billPayload: () => ({}), invoicePayload: () => ({}), qboClient: vi.fn() }));

import { gatherBills, pullPaymentsFromQuickBooks } from "@/lib/qbo-sync";

type Res = { data: unknown[] | null; error: { message: string } | null };
/** A stand-in for the database: each table answers with a fixed result and records inserts. */
function fakeDb(tables: Record<string, Res>, inserts: unknown[] = []) {
  return {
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

  it("doesn't record a payment again when the payments read fails", async () => {
    const inserts: unknown[] = [];
    const db = fakeDb(
      {
        qbo_links: { data: [{ entity: "client_invoice", local_id: "inv1", qbo_id: "77" }], error: null },
        client_invoices: { data: [{ id: "inv1" }], error: null },
        client_payments: { data: null, error: { message: "down" } },
      },
      inserts,
    );
    const qb = { balances: async () => new Map([["77", { total: 1000, balance: 0 }]]) };
    await expect(pullPaymentsFromQuickBooks(db, qb as never)).rejects.toThrow(/client payments/);
    expect(inserts).toEqual([]);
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

  it("treats a payment the other sync already recorded as done, not as an error", async () => {
    const db = fakeDb({
      qbo_links: { data: [{ entity: "client_invoice", local_id: "inv1", qbo_id: "77" }], error: null },
      client_invoices: { data: [{ id: "inv1" }], error: null },
      client_payments: { data: [], error: null },
    });
    const dup = db as unknown as { from: (t: string) => Record<string, unknown> };
    const from = dup.from.bind(dup);
    dup.from = (t: string) => {
      const q = from(t);
      if (t === "client_payments") q.insert = () => Promise.resolve({ error: { message: "duplicate key", code: "23505" } });
      return q;
    };
    const qb = { balances: async () => new Map([["77", { total: 1000, balance: 0 }]]) };
    const r = await pullPaymentsFromQuickBooks(db, qb as never);
    expect(r).toEqual({ bills: 0, invoices: 0, errors: [] });
  });
});
