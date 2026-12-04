import { describe, expect, it } from "vitest";
import { ledgerRows, vendorKey, vendorList, type CostRow, type SubInvoiceRow } from "@/lib/vendors";

const cost = (o: Partial<CostRow>): CostRow => ({
  id: Math.random().toString(36).slice(2), project_id: "p1", vendor: "Alder Architecture", invoice_no: null, entry_date: "2026-06-01",
  account: "Construction WIP", category: null, description: null, amount: 100, source: "yardi_payee_ledger", ...o,
});
const inv = (o: Partial<SubInvoiceRow>): SubInvoiceRow => ({
  id: Math.random().toString(36).slice(2), sub_id: "s1", project_id: "p2", invoice_no: "7", invoice_date: "2026-07-01",
  amount: 500, description: null, status: "paid", paid_date: "2026-07-10", paid_ref: "1201", ...o,
});

describe("vendor ledgers", () => {
  it("matches names without caring about case or spaces", () => {
    expect(vendorKey("  Alder  Architecture ")).toBe("alder architecture");
  });

  it("lists each vendor once with totals, and adds subs' invoices", () => {
    const list = vendorList(
      [cost({ amount: 100 }), cost({ vendor: "ALDER ARCHITECTURE", amount: 50, unpaid: 50 }), cost({ vendor: "Home Depot", amount: 20 })],
      [{ id: "s1", name: "Alder Architecture" }],
      [inv({ amount: 500 }), inv({ amount: 300, status: "approved", paid_date: null, paid_ref: null }), inv({ status: "rejected" })],
    );
    const alder = list.find((v) => v.key === "alder architecture")!;
    expect(alder.bills).toBe(4);
    expect(alder.total).toBe(950);
    expect(alder.unpaid).toBe(350);
    expect(alder.subId).toBe("s1");
    expect(list.map((v) => v.name)).toEqual(["Alder Architecture", "Home Depot"]);
  });

  it("shows check numbers, skips cost lines made from sub invoices, newest first", () => {
    const rows = ledgerRows(
      [cost({ payment_no: "295", unpaid: 0, entry_date: "2026-05-01" }), cost({ source: "sub_invoice" })],
      [inv({})],
    );
    expect(rows.map((r) => [r.date, r.checkNo, r.unpaid])).toEqual([
      ["2026-07-01", "1201", 0],
      ["2026-05-01", "295", 0],
    ]);
    expect(rows[0].checkDate).toBe("2026-07-10");
  });
});
