import { afterEach, describe, expect, it, vi } from "vitest";
import { addTradeAccounts, qboClient } from "@/lib/qbo";
import { seal } from "@/lib/qbo-secret";
import { defaultType } from "@/lib/cost-groups";
import { ACCOUNT_GROUPS, JOB_ACCOUNTS, RENAMED, categoryFor, tradeAccount } from "@/lib/qbo-trades";
import { TRADES } from "@/lib/trades";

describe("tradeAccount", () => {
  it("has an account for every trade Job Manager puts out to bid", () => {
    // Fire sprinklers has none until a job needs it: those bills wait in the Settings account.
    for (const t of TRADES) if (t.trade !== "Fire sprinklers") expect(JOB_ACCOUNTS, t.trade).toContain(tradeAccount(t.trade));
  });
  it("uses the package's trade first, then the contract title, then the sub's trade", () => {
    expect(tradeAccount("Paving", "Site work", "Concrete")).toBe("Paving");
    expect(tradeAccount(null, "Driveway asphalt", "Concrete")).toBe("Paving");
    expect(tradeAccount(null, "Building 5", "Concrete")).toBe("Concrete and foundation");
    expect(tradeAccount(null, "Building 5", "Testing")).toBeNull();
  });
  it("files the other accounts under Job Manager's own categories", () => {
    expect(categoryFor("Lumber and materials")).toBe("Lumber & Building Materials");
    expect(categoryFor("Construction interest")).toBe("Loan Interest");
    expect(categoryFor("Plumbing")).toBe("Plumbing");
    expect(categoryFor("Loan fees")).toBe(categoryFor("Loan fees and appraisals"));
    for (const [old, now] of Object.entries(RENAMED)) expect(JOB_ACCOUNTS, old).toContain(now);
  });
  it("gives every account the cost type it belongs under", () => {
    const types = Object.fromEntries(ACCOUNT_GROUPS.map((g) => [g.group, [...new Set(g.accounts.map((a) => defaultType(categoryFor(a.name))))]]));
    expect(types).toEqual({
      "Trade Contractors": ["hard"],
      "Materials and Equipment": ["hard"],
      "Indirect and Soft Costs": ["soft"],
      // Your own crew's hours build the building.
      "General Conditions": ["hard", "site_running"],
      "Financing Costs": ["interest", "loan_fees", "insurance_taxes"],
      "Real Estate Assets": ["land"],
    });
  });
  it("takes the trade named first when there are two", () => {
    expect(tradeAccount("Plumbing & HVAC")).toBe("Plumbing");
    expect(tradeAccount("Drywall & Paint")).toBe("Drywall");
    expect(tradeAccount("Water, sewer and site utilities")).toBe("Utility connections");
    expect(tradeAccount("Well and septic")).toBe("Well and water");
    expect(tradeAccount("Sanitary sewer")).toBe("Septic and sewer");
    expect(tradeAccount("Metal roofing")).toBe("Roofing");
    expect(tradeAccount("Under-slab insulation")).toBe("Concrete and foundation");
  });
});

describe("trade accounts in QuickBooks", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const cogs = { AccountType: "Cost of Goods Sold", AccountSubType: "CostOfLaborCos" };
  const setup = (accounts: { Id: string; Name: string; AccountType: string; AccountSubType: string }[], expense_account = "Subcontractors") => {
    vi.stubEnv("QBO_CLIENT_ID", "a");
    vi.stubEnv("QBO_CLIENT_SECRET", "b");
    vi.stubEnv("QBO_REDIRECT_URI", "https://jobs.example.com/qbo/callback");
    const made: Record<string, string>[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: string }) => {
      if (init.method === "POST") {
        made.push(JSON.parse(init.body!));
        return Response.json({ Account: { Id: "99" } });
      }
      const q = new URL(url).searchParams.get("query")!;
      return Response.json({ QueryResponse: { Account: accounts.filter((a) => q.includes(`'${a.Name}'`)) } });
    });
    const conn = { realm_id: seal("1", "b"), access_token: seal("t", "b"), refresh_token: seal("r", "b"), access_expires_at: "2999-01-01", expense_account, income_item: "Construction" };
    const db = { from: () => ({ select: () => ({ maybeSingle: async () => ({ data: conn }) }) }) } as never;
    return { db, made };
  };
  const subs = { Id: "1", Name: "Subcontractors", ...cogs };

  it("adds only the missing ones, as the same type as the account for sub bills", async () => {
    const { db, made } = setup([subs, { Id: "2", Name: "Plumbing", ...cogs }]);
    expect(await addTradeAccounts(db)).toEqual({ made: JOB_ACCOUNTS.length - 1, renamed: 0, wrongType: [] });
    expect(made).toContainEqual({ Name: "Paving", ...cogs });
    expect(made.map((m) => m.Name)).not.toContain("Plumbing");
  });
  it("makes the asset catch-all first when it's the one picked and isn't there", async () => {
    const { db, made } = setup([], "Construction in progress");
    expect((await addTradeAccounts(db)).made).toBe(JOB_ACCOUNTS.length + 1);
    expect(made[0]).toEqual({ Name: "Construction in progress", AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" });
    expect(new Set(made.map((m) => m.AccountType))).toEqual(new Set(["Fixed Asset"]));
  });
  it("renames the ones it made under an older name, and nobody else's", async () => {
    const asset = { AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" };
    const { db, made } = setup([
      { Id: "1", Name: "Construction in progress", ...asset },
      { Id: "2", Name: "Concrete", ...asset },
      { Id: "3", Name: "Property tax", AccountType: "Expense", AccountSubType: "TaxesPaid" },
    ], "Construction in progress");
    expect(await addTradeAccounts(db)).toMatchObject({ made: JOB_ACCOUNTS.length - 1, renamed: 1 });
    expect(made).toContainEqual({ Id: "2", Name: "Concrete and foundation", ...asset });
    expect(made).toContainEqual({ Name: "Property tax during construction", ...asset });
  });
  it("keeps a client job's bills out of the building accounts", async () => {
    const { db } = setup([subs, { Id: "2", Name: "Plumbing", ...cogs }], "Construction in progress");
    expect(await (await qboClient(db)).billAccount("Plumbing", true)).toBe("1");
  });
  it("posts to the trade's account, and to the Settings account when there's no trade", async () => {
    const { db } = setup([subs, { Id: "2", Name: "Plumbing", ...cogs }]);
    const qb = await qboClient(db);
    expect(await qb.billAccount("Plumbing")).toBe("2");
    expect(await qb.billAccount(null)).toBe("1");
  });
  it("stops the bill when the trade's account is missing or the wrong type", async () => {
    const { db } = setup([subs, { Id: "2", Name: "Painting", AccountType: "Expense", AccountSubType: "Other" }]);
    const qb = await qboClient(db);
    await expect(qb.billAccount("Paving")).rejects.toThrow(/Set up job accounts/);
    await expect(qb.billAccount("Painting")).rejects.toThrow(/different type/);
  });
});
