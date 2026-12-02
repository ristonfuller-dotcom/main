import { afterEach, describe, expect, it, vi } from "vitest";
import { billPayload, billsCsv, invoicePayload, invoicesCsv, toCsv } from "@/lib/qbo";

describe("QuickBooks payloads", () => {
  it("builds a bill tagged to the job for job costing", () => {
    const b = billPayload(
      { vendor: "Arctic Plumbing", job: "Fourplex 5", date: "2026-12-01", docNumber: "INV-101", amount: 12000, description: "Rough-in" },
      { vendorId: "56", accountId: "7", jobCustomerId: "88" },
    );
    expect(b).toMatchObject({
      VendorRef: { value: "56" },
      TxnDate: "2026-12-01",
      DocNumber: "INV-101",
      Line: [{ Amount: 12000, DetailType: "AccountBasedExpenseLineDetail", AccountBasedExpenseLineDetail: { AccountRef: { value: "7" }, CustomerRef: { value: "88" } } }],
    });
  });

  it("builds an invoice with one line per invoice line", () => {
    const i = invoicePayload(
      { customer: "Jane Smith", date: "2026-12-02", dueDate: "2026-12-17", docNumber: "12-1", lines: [{ description: "10% of contract", amount: 1100 }, { description: "CO #1", amount: 11000 }] },
      { customerId: "3", itemId: "9" },
    );
    expect(i.Line).toHaveLength(2);
    expect(i).toMatchObject({ CustomerRef: { value: "3" }, DueDate: "2026-12-17", DocNumber: "12-1" });
    expect(i.Line[1].SalesItemLineDetail).toEqual({ ItemRef: { value: "9" }, Qty: 1, UnitPrice: 11000 });
  });

  it("writes import files QuickBooks accepts, and defuses spreadsheet formulas", () => {
    const csv = billsCsv([{ vendor: "A, Inc", job: "Job", date: "2026-12-01", docNumber: null, amount: 5, description: "=cmd", account: "Subs" }]);
    expect(csv.split("\r\n")[1]).toBe(',"A, Inc",12/01/2026,12/01/2026,,,Job,Subs,\'=cmd,5.00,Job');
    expect(invoicesCsv([{ customer: "Jane", date: "2026-12-02", dueDate: null, docNumber: "1-1", item: "Construction", lines: [{ description: "x", amount: 2 }] }])).toContain("1-1,Jane,12/02/2026,,Construction,x,1,2.00,2.00");
    expect(toCsv([['he said "hi"']])).toBe('"he said ""hi"""\r\n');
  });
});

describe("QuickBooks connection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("stays off until the Intuit app settings are present", async () => {
    vi.stubEnv("QBO_CLIENT_ID", "");
    const { qboConfig, authorizeUrl } = await import("@/lib/qbo");
    expect(qboConfig()).toBeNull();
    vi.stubEnv("QBO_CLIENT_ID", "abc");
    vi.stubEnv("QBO_CLIENT_SECRET", "s");
    vi.stubEnv("QBO_REDIRECT_URI", "https://jobs.example.com/qbo/callback");
    const u = new URL(authorizeUrl("xyz"));
    expect(u.origin + u.pathname).toBe("https://appcenter.intuit.com/connect/oauth2");
    expect(u.searchParams.get("scope")).toBe("com.intuit.quickbooks.accounting");
    expect(u.searchParams.get("state")).toBe("xyz");
  });
});
