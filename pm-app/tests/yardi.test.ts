import { describe, expect, it } from "vitest";
import {
  guessCategory,
  isConstructionAccount,
  isJobCostSummary,
  isPayeeLedger,
  parseJobCostSummary,
  parsePayeeLedger,
} from "@/lib/importers/yardi";

describe("Job Cost Summary", () => {
  const rows = [
    ["Sample Co"],
    ["Job Cost Summary"],
    ["Period = 01/2026-10/2026"],
    [],
    ["Job", "Category", "Budget", "Original", "Contract", "Revised", "", "", "Billed To Date", "Cost To Complete"],
    ["", "", "", "Contract", "Change Orders", "Contract"],
    ["Bldg A", "Framing", 50000, 48000, 1000, 49000, null, null, "30,000.00", 19000],
    ["", "Roofing", 20000, 0, 0, 0, null, null, "(500.00)", 0],
    ["Total Bldg A"],
    ["Bldg B", "Framing", 10000, 0, 0, 0, null, null, 0, 0],
    ["Grand Total"],
  ];

  it("finds jobs, lines and the period end", () => {
    expect(isJobCostSummary(rows)).toBe(true);
    const r = parseJobCostSummary(rows);
    expect(r.periodEnd).toBe("2026-10-31");
    expect(r.jobs.map((j) => j.name)).toEqual(["Bldg A", "Bldg B"]);
    expect(r.jobs[0].lines[0]).toMatchObject({ category: "Framing", budget: 50000, changeOrders: 1000, billedToDate: 30000 });
    expect(r.jobs[0].lines[1].billedToDate).toBe(-500);
  });

  it("rejects other sheets", () => {
    expect(() => parseJobCostSummary([["hello"]])).toThrow(/Job Cost Summary/);
  });
});

describe("Payee Ledger", () => {
  const rows = [
    ["Payee Ledger"],
    ["Property = Harbor View"],
    ["", "Payee", "Invoice Number", "Invoice Date", "Expense Account", "Amount", "Description"],
    ["", "Spenard Builders Supply", "1001", "03/05/2026", "1520-0000 Buildings", 1234.567, "Lumber"],
    ["", "Matanuska Electric Association", "2", new Date(Date.UTC(2026, 3, 1)), "6100 Utilities", 80, "Power"],
    ["Total", "", "", "", "", 1314.57, ""],
  ];

  it("reads entries and totals by account", () => {
    expect(isPayeeLedger(rows)).toBe(true);
    const r = parsePayeeLedger(rows);
    expect(r.property).toBe("Harbor View");
    expect(r.entries).toHaveLength(2);
    expect(r.entries[0]).toMatchObject({ amount: 1234.57, date: "2026-03-05", invoiceNo: "1001" });
    expect(r.entries[1].date).toBe("2026-04-01");
    expect(r.accounts[0]).toEqual({ account: "1520-0000 Buildings", total: 1234.57, count: 1 });
  });

  it("tells construction accounts apart and guesses categories", () => {
    expect(isConstructionAccount("1520-0000 Buildings")).toBe(true);
    expect(isConstructionAccount("6100 Utilities")).toBe(false);
    expect(guessCategory("Spenard Builders Supply", "")).toBe("Lumber & Materials");
    expect(guessCategory("Matanuska Electric Association", "")).toBe("Utilities");
    expect(guessCategory("ABC Plumbing", "")).toBe("Plumbing");
    expect(guessCategory("Joe", "misc", new Map([["joe", "Drywall"]]))).toBe("Drywall");
    expect(guessCategory("Joe", "roof repair", new Map([["joe", "Drywall"]]))).toBe("Roofing");
    expect(guessCategory("Joe", "misc")).toBeNull();
  });
});

describe("bank and loan costs", () => {
  it("finds interest, loan fees, bank fees and builders risk, but not principal", async () => {
    const { financingCategory } = await import("@/lib/importers/yardi");
    const f = (account: string, description: string) => financingCategory({ account, description, vendor: "" });
    expect(f("70300000 – Note Payable Interest", "Monthly Interest Payment")).toBe("Construction Loan Interest");
    expect(f("22200000 – Mortgage Principal - Northrim Bank", "Loan Fee Withdrawal 10/27/2025")).toBe("Loan Fees");
    expect(f("22200000 – Mortgage Principal - Northrim Bank", "Inspection Fee 10/27/2025")).toBe("Loan Fees");
    expect(f("22200000 – Mortgage Principal - Northrim Bank", "Northrim Construction Draw")).toBeNull();
    expect(f("67400000 – Banking Fees", "Account Verification")).toBe("Bank Fees");
    expect(f("51850000 – Insurance - Builders Risk Insurance", "Policy")).toBe("Builders Risk");
    expect(f("56100000 – Utilities - Vacant Suite", "Electric")).toBeNull();
  });
});
