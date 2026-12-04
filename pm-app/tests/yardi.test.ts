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
    expect(guessCategory("Spenard Builders Supply", "")).toBe("Lumber & Building Materials");
    expect(guessCategory("Spenard Builders Supply", "Roof Truss package")).toBe("Trusses");
    expect(guessCategory("Builders Choice", "Building 1-A - Windows")).toBe("Windows");
    expect(guessCategory("Matanuska Electric Association Inc (MEA)", "")).toBe("Utility Connections");
    expect(guessCategory("Lowes Home Improvement", "Bathroom vanities")).toBe("Interior Finishes");
    expect(guessCategory("Home Depot - Wasilla", "door knobs")).toBe("Doors & Hardware");
    expect(guessCategory("Home Depot - Wasilla", "screws and tape")).toBe("Supplies, Tools & Small Materials");
    expect(guessCategory("ABC Plumbing", "")).toBe("Plumbing & HVAC");
    expect(guessCategory("Joe", "misc", new Map([["joe", "Drywall"]]))).toBe("Drywall");
    expect(guessCategory("Joe", "misc")).toBeNull();
  });
});

describe("which ledger rows are job cost", () => {
  it("keeps Buildings and the real job costs, leaves out card payments, draws and operating", async () => {
    const { jobCostAccount } = await import("@/lib/importers/yardi");
    const f = (account: string, description = "", amount = 100) => jobCostAccount({ account, description, amount });
    expect(f("15200000 – Buildings")).toBe("");
    expect(f("70300000 – Note Payable Interest", "Monthly Interest Payment")).toBe("Interest & Financing");
    expect(f("22200000 – Mortgage Principal - Northrim Bank", "Loan Fee Withdrawal 10/27/2025", 380)).toBe("Interest & Financing");
    expect(f("22200000 – Mortgage Principal - Northrim Bank", "Inspection Fee 10/27/2025", -380)).toBe("Interest & Financing");
    expect(f("22200000 – Mortgage Principal - Northrim Bank", "Withdrawal Processed Twice", 283322.22)).toBeNull();
    expect(f("51850000 – Insurance - Builders Risk Insurance")).toBe("Insurance");
    expect(f("51800000 – Insurance - General Liability")).toBe("Insurance");
    expect(f("54700000 – Real Property Tax")).toBe("Taxes & Fees");
    expect(f("68500000 – Licenses, Fees & Permits")).toBe("Taxes & Fees");
    expect(f("21650000 – Credit Card Suspense Account")).toBeNull();
    expect(f("21600000 – Credit Card Accounts Payable Account")).toBeNull();
    expect(f("31200000 – Owner Contribution")).toBeNull();
    expect(f("67400000 – Banking Fees")).toBeNull();
    expect(f("56100000 – Utilities - Vacant Suite")).toBeNull();
  });
});

describe("bills entered twice", () => {
  it("drops unpaid copies of paid bills and card double entries, keeps building splits", async () => {
    const { findDuplicates } = await import("@/lib/importers/yardi");
    const e = (vendor: string, invoiceNo: string, date: string, amount: number, unpaid: number, paymentNo: string, description = "x") => ({
      vendor, invoiceNo, date, amount, unpaid, paymentNo, description, account: "15200000 – Buildings", paymentDate: null,
    });
    const rows = [
      e("Lowes", "1", "2026-02-17", 468.2, 0, "N/A"),
      e("Lowes", "1", "2026-02-18", 468.2, 468.2, ""), // unpaid copy -> dup
      e("Home Depot", "WH4", "2026-08-11", 152.39, 0, "N/A", "Punch list"),
      e("Home Depot", "WH4", "2026-08-11", 152.39, 0, "N/A", "Fire extinguishers - AMEX x2042"), // card copy -> dup
      e("Wrucks", "CG5", "2025-10-06", 4719.1, 0, "116", "Building A Carpet"),
      e("Wrucks", "CG5", "2025-10-06", 4719.1, 0, "116", "Building B Carpet"),
      e("Denali Refuse", "01-2", "2026-01-28", 90, 0, "N/A", "Dumpster"),
      e("Denali Refuse", "01-2", "2026-01-28", 90, 0, "N/A", "Dumpster"),
      e("Lavender", "25-405", "2025-08-08", 570, 0, "106"),
      e("Lavender", "25-405", "2025-08-08", 570, 570, ""), // kept: a reversal backs it out
      e("Lavender", "25-405", "2025-08-28", -570, -570, ""),
    ];
    expect([...findDuplicates(rows).keys()].sort()).toEqual([1, 3]);
  });
});
