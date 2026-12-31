import { afterEach, describe, expect, it, vi } from "vitest";
import { addTradeAccounts, qboClient } from "@/lib/qbo";
import { seal } from "@/lib/qbo-secret";
import { JOB_ACCOUNTS, TRADE_ACCOUNTS, categoryFor, tradeAccount } from "@/lib/qbo-trades";
import { TRADES } from "@/lib/trades";

describe("tradeAccount", () => {
  it("has an account for every trade Job Manager puts out to bid", () => {
    for (const t of TRADES) expect(TRADE_ACCOUNTS, t.trade).toContain(tradeAccount(t.trade));
  });
  it("uses the package's trade first, then the contract title, then the sub's trade", () => {
    expect(tradeAccount("Paving", "Site work", "Concrete")).toBe("Paving");
    expect(tradeAccount(null, "Driveway asphalt", "Concrete")).toBe("Paving");
    expect(tradeAccount(null, "Building 5", "Concrete")).toBe("Concrete");
    expect(tradeAccount(null, "Building 5", "Testing")).toBeNull();
  });
  it("files the other accounts under Job Manager's own categories", () => {
    expect(categoryFor("Lumber and materials")).toBe("Lumber & Building Materials");
    expect(categoryFor("Construction interest")).toBe("Loan Interest");
    expect(categoryFor("Plumbing")).toBe("Plumbing");
  });
  it("takes the trade named first when there are two", () => {
    expect(tradeAccount("Plumbing & HVAC")).toBe("Plumbing");
    expect(tradeAccount("Drywall & Paint")).toBe("Drywall");
    expect(tradeAccount("Water, sewer and site utilities")).toBe("Site utilities");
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
    expect(await addTradeAccounts(db)).toEqual({ made: JOB_ACCOUNTS.length - 1, wrongType: [] });
    expect(made).toContainEqual({ Name: "Paving", ...cogs });
    expect(made.map((m) => m.Name)).not.toContain("Plumbing");
  });
  it("makes the asset catch-all first when it's the one picked and isn't there", async () => {
    const { db, made } = setup([], "Construction in progress");
    expect((await addTradeAccounts(db)).made).toBe(JOB_ACCOUNTS.length + 1);
    expect(made[0]).toEqual({ Name: "Construction in progress", AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" });
    expect(new Set(made.map((m) => m.AccountType))).toEqual(new Set(["Fixed Asset"]));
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
