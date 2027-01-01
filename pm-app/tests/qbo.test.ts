import { afterEach, describe, expect, it, vi } from "vitest";
import { JOB_ACCOUNTS } from "@/lib/qbo-trades";
import { billPayload, billsCsv, invoicePayload, invoicesCsv, saveConnection, toCsv } from "@/lib/qbo";
import { seal, unseal } from "@/lib/qbo-secret";

describe("QuickBooks payloads", () => {
  it("builds a bill tagged to the job for job costing", () => {
    const b = billPayload(
      { vendor: "Arctic Plumbing", job: "Fourplex 5", date: "2026-12-01", docNumber: "INV-101", amount: 12000, lines: [{ amount: 9000, description: "Rough-in" }, { amount: 3000, description: "Drains" }] },
      { vendorId: "56", accountIds: ["7", "8"], jobCustomerId: "88", locationId: "31" },
    );
    expect(b).toMatchObject({
      VendorRef: { value: "56" },
      DepartmentRef: { value: "31" },
      TxnDate: "2026-12-01",
      DocNumber: "INV-101",
      Line: [
        { Amount: 9000, DetailType: "AccountBasedExpenseLineDetail", AccountBasedExpenseLineDetail: { AccountRef: { value: "7" }, CustomerRef: { value: "88" } } },
        { Amount: 3000, AccountBasedExpenseLineDetail: { AccountRef: { value: "8" }, CustomerRef: { value: "88" } } },
      ],
    });
  });

  it("builds an invoice with one line per invoice line", () => {
    const i = invoicePayload(
      { customer: "Jane Smith", date: "2026-12-02", dueDate: "2026-12-17", docNumber: "12-1", lines: [{ description: "10% of contract", amount: 1100 }, { description: "CO #1", amount: 11000 }] },
      { customerId: "3", itemId: "9", locationId: "31" },
    );
    expect(i.Line).toHaveLength(2);
    expect(i).toMatchObject({ CustomerRef: { value: "3" }, DepartmentRef: { value: "31" }, DueDate: "2026-12-17", DocNumber: "12-1" });
    expect(i.Line[1].SalesItemLineDetail).toEqual({ ItemRef: { value: "9" }, Qty: 1, UnitPrice: 11000 });
  });

  it("writes import files QuickBooks accepts, and defuses spreadsheet formulas", () => {
    const csv = billsCsv([{ vendor: "A, Inc", job: "Job", date: "2026-12-01", docNumber: null, amount: 7, lines: [{ amount: 5, description: "=cmd", account: "Subs" }, { amount: 2, description: "x", account: "Paving" }] }]);
    expect(csv.split("\r\n")[1]).toBe(',"A, Inc",12/01/2026,12/01/2026,,,Job,Subs,\'=cmd,5.00,Job');
    expect(csv.split("\r\n")[2]).toBe(',"A, Inc",12/01/2026,12/01/2026,,,Job,Paving,x,2.00,Job');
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

describe("QuickBooks jobs and payments", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("puts each job under its client, and reads open balances", async () => {
    vi.stubEnv("QBO_CLIENT_ID", "abc");
    vi.stubEnv("QBO_CLIENT_SECRET", "s");
    vi.stubEnv("QBO_REDIRECT_URI", "https://jobs.example.com/qbo/callback");
    const calls: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const u = decodeURIComponent(url);
      calls.push({ method: init.method!, url: u, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.includes("from Customer")) return json({ QueryResponse: {} });
      if (u.includes("/customer?")) {
        const b = JSON.parse(String(init.body));
        return json({ Customer: { Id: b.ParentRef ? "200" : "100" } });
      }
      if (u.includes("from Bill")) return json({ QueryResponse: { Bill: [{ Id: "7", Balance: 0, TotalAmt: 500 }] } });
      return json({});
    });
    const fakeDb = {
      from: () => ({
        select: () => ({ maybeSingle: async () => ({ data: { realm_id: seal("1", "s"), access_token: seal("t", "s"), refresh_token: seal("r", "s"), access_expires_at: "2999-01-01", expense_account: "Subs", income_item: "Construction" } }) }),
      }),
    };
    const { qboClient } = await import("@/lib/qbo");
    const qb = await qboClient(fakeDb as never);
    expect(await qb.findOrCreateJob("Smith addition", "Jane Smith")).toBe("200");
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts[0].body).toEqual({ DisplayName: "Jane Smith" });
    expect(posts[1].body).toEqual({ DisplayName: "Smith addition", ParentRef: { value: "100" }, Job: true, BillWithParent: true });
    // In-house job: no client, so the job is a top-level customer.
    expect(await qb.findOrCreateJob("Fourplex 5", null)).toBe("100");
    expect(calls.filter((c) => c.method === "POST").at(-1)!.body).toEqual({ DisplayName: "Fourplex 5" });
    const bal = await qb.balances("Bill", ["7"]);
    expect(bal.get("7")).toEqual({ balance: 0, total: 500 });
    expect(calls.at(-1)!.url).toContain("select * from Bill where Id IN ('7')");
  });
});

describe("QuickBooks connect, check and disconnect", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const setup = (expires = "2999-01-01") => {
    vi.stubEnv("QBO_CLIENT_ID", "abc");
    vi.stubEnv("QBO_CLIENT_SECRET", "s");
    vi.stubEnv("QBO_REDIRECT_URI", "https://jobs.example.com/qbo/callback");
    const deleted: string[] = [];
    const row = { realm_id: seal("1", "s"), access_token: seal("t", "s"), refresh_token: seal("secret-r", "s"), access_expires_at: expires, expense_account: "Subs", income_item: "Construction" };
    const db = {
      from: (t: string) => ({
        select: () => ({ maybeSingle: async () => ({ data: row }) }),
        delete: () => ({ eq: async () => (deleted.push(t), { error: null }) }),
      }),
    };
    return { db: db as never, deleted };
  };

  it("forgets the sign-in here even when Intuit doesn't confirm the disconnect", async () => {
    const { db, deleted } = setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { removeConnection } = await import("@/lib/qbo");
    vi.stubGlobal("fetch", async () => new Response("", { status: 200 }));
    expect(await removeConnection(db)).toEqual({ revoked: true });
    vi.stubGlobal("fetch", async () => new Response("", { status: 500, headers: { intuit_tid: "tid-9" } }));
    expect(await removeConnection(db)).toEqual({ revoked: false });
    expect(deleted).toEqual(["qbo_connection", "qbo_connection"]);
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("intuit_tid=tid-9");
    expect(logged).not.toContain("secret-r");
  });

  it("never logs the company id or QuickBooks' own words, which can hold names", async () => {
    const { db } = setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => new Response('{"Fault":{"Error":[{"Message":"Duplicate Name Arctic Plumbing","code":"6240"}]}}', { status: 400, headers: { intuit_tid: "tid-3" } }));
    const { checkConnection } = await import("@/lib/qbo");
    await expect(checkConnection(db)).rejects.toThrow(/Arctic Plumbing/);
    expect(log.mock.calls.flat().join(" ")).toBe("[qbo] GET /companyinfo failed: 400 intuit_tid=tid-3 code=6240");
  });

  it("says to connect again when the saved sign-in ran out", async () => {
    const { db } = setup("2000-01-01");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => new Response('{"error":"invalid_grant"}', { status: 400 }));
    const { checkConnection } = await import("@/lib/qbo");
    await expect(checkConnection(db)).rejects.toThrow(/connect again/);
  });

  it("finds or makes the job's Location, reusing one grouped under a parent", async () => {
    const { db } = setup();
    const { qboClient } = await import("@/lib/qbo");
    let tracking = true;
    let found: unknown[] = [{ Id: "31", Name: "Example job", SubDepartment: true, FullyQualifiedName: "Example LLC:Example job" }];
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const u = decodeURIComponent(url);
      calls.push(`${init.method} ${u}`);
      if (u.includes("/preferences")) return new Response(JSON.stringify({ Preferences: { AccountingInfoPrefs: { TrackDepartments: tracking } } }));
      if (init.method === "POST") return new Response(JSON.stringify({ Department: { Id: "32" } }));
      return new Response(JSON.stringify({ QueryResponse: found.length ? { Department: found } : {} }));
    });
    expect(await (await qboClient(db)).locationFor("Example job")).toBe("31");
    expect(calls.some((c) => c.includes("Name = 'Example job'"))).toBe(true);
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
    found = [];
    expect(await (await qboClient(db)).locationFor("New job")).toBe("32");
    found = [{ Id: "1" }, { Id: "2" }];
    await expect((await qboClient(db)).locationFor("Twice")).rejects.toThrow(/more than one Location/);

    calls.length = 0;
    tracking = false;
    await expect((await qboClient(db)).locationFor("Example job")).rejects.toThrow(/Location tracking is off/);
    expect(calls).toHaveLength(1);
  });

  it("checks the link with reads only, and names what QuickBooks is missing", async () => {
    const { db } = setup();
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      methods.push(init.method!);
      const u = decodeURIComponent(url);
      if (u.includes("/preferences")) return new Response(JSON.stringify({ Preferences: { AccountingInfoPrefs: { TrackDepartments: false } } }));
      if (u.includes("/companyinfo/1")) return new Response(JSON.stringify({ CompanyInfo: { CompanyName: "Example Co" } }));
      return new Response(JSON.stringify({ QueryResponse: u.includes("from Account") ? { Account: [{ Id: "7", Name: "Plumbing" }] } : {} }));
    });
    const { checkConnection } = await import("@/lib/qbo");
    expect(await checkConnection(db)).toEqual({ company: "Example Co", missing: ['product/service "Construction"', expect.stringMatching(/Location tracking/)], tradesMissing: JOB_ACCOUNTS.length - 1 });
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });
});

describe("QuickBooks sign-in is stored encrypted", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("opens only with the same client secret, and only when unchanged", () => {
    const locked = seal("refresh-123", "s");
    expect(locked).not.toContain("refresh-123");
    expect(seal("refresh-123", "s")).not.toBe(locked);
    expect(unseal(locked, "s")).toBe("refresh-123");
    expect(unseal(locked, "other")).toBeNull();
    expect(unseal(locked.slice(0, -4) + "AAAA", "s")).toBeNull();
    expect(unseal("refresh-123", "s")).toBeNull();
  });

  it("saves no readable token or company id, and keeps automatic sending only for the same company", async () => {
    vi.stubEnv("QBO_CLIENT_ID", "abc");
    vi.stubEnv("QBO_CLIENT_SECRET", "s");
    vi.stubEnv("QBO_REDIRECT_URI", "https://jobs.example.com/qbo/callback");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ access_token: "plain-a", refresh_token: "plain-r", expires_in: 3600 })));
    let row: Record<string, unknown> | null = null;
    const db = {
      from: () => ({
        select: () => ({ maybeSingle: async () => ({ data: row }) }),
        upsert: async (r: Record<string, unknown>) => ((row = r), { error: null }),
      }),
    } as never;
    await saveConnection(db, "code", "company-77");
    expect(JSON.stringify(row)).not.toMatch(/plain-a|plain-r|company-77/);
    expect(row).toMatchObject({ auto_send_bills: false });
    await saveConnection(db, "code", "company-77");
    expect(row).not.toHaveProperty("auto_send_bills");
    await saveConnection(db, "code", "company-88");
    expect(row).toMatchObject({ auto_send_bills: false });
  });
});
