// The Claude connector: sign-in rules (OAuth with PKCE), tokens, and the
// read-only tools. Runs on an in-memory copy of the built-in database.
import { beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "crypto";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin } = await import("@/lib/local/db");
const oauth = await import("@/lib/mcp/oauth");
const { handleRpc } = await import("@/lib/mcp/server");
const { myList } = await import("@/lib/today");

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const b64 = (b: Buffer) => b.toString("base64url");
const pkce = () => {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(createHash("sha256").update(verifier).digest()) };
};

let owner = "";
let client = "";
let jobId = "";

async function newUser(email: string): Promise<string> {
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]));
  return rows[0].id;
}

async function signIn(userId: string, p = pkce(), scope?: string) {
  const req = await oauth.checkAuthorize({
    response_type: "code", client_id: client, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: "xyz", scope,
  });
  if ("error" in req) throw new Error(req.error);
  const code = await oauth.createCode(req, userId);
  return { code, ...p };
}

beforeAll(async () => {
  owner = await newUser("owner@example.com");
  await asAdmin((db) => db.query("update public.profiles set role = 'owner', full_name = 'Owner' where id = $1", [owner]));
  const { rows } = await asAdmin((db) =>
    db.query<{ id: string }>("insert into public.projects (name, status, address) values ('Hillside Duplex', 'active', '12 Hill Rd') returning id"),
  );
  jobId = rows[0].id;
  await asAdmin(async (db) => {
    await db.query("insert into public.todos (project_id, title, planned_for) values ($1, 'Order trusses', current_date - 2)", [jobId]);
    await db.query("insert into public.todos (title) values ('Call the bank')");
    await db.query(
      "insert into public.schedule_tasks (project_id, name, start_date, end_date) values ($1, 'Framing', current_date - 1, current_date + 5)",
      [jobId],
    );
    await db.query("insert into public.daily_logs (project_id, log_date, work_done) values ($1, current_date, 'Set the sill plates')", [jobId]);
  });
  client = (await oauth.registerClient({ client_name: "Claude", redirect_uris: [CALLBACK] })).client_id;
}, 60000);

describe("where an app may send you back to", () => {
  it("allows Claude's callback and loopback addresses only", () => {
    expect(oauth.redirectAllowed(CALLBACK)).toBe(true);
    expect(oauth.redirectAllowed("http://localhost:4123/callback")).toBe(true);
    expect(oauth.redirectAllowed("http://127.0.0.1:9/callback")).toBe(true);
    expect(oauth.redirectAllowed("https://evil.example/api/mcp/auth_callback")).toBe(false);
    expect(oauth.redirectAllowed("https://claude.ai.evil.example/api/mcp/auth_callback")).toBe(false);
    expect(oauth.redirectAllowed("http://localhost.evil.example/callback")).toBe(false);
  });
  it("refuses to register an app with another address", async () => {
    await expect(oauth.registerClient({ redirect_uris: ["https://evil.example/cb"] })).rejects.toThrow();
  });
  it("needs a PKCE challenge and the registered address", async () => {
    const base = { response_type: "code", client_id: client, redirect_uri: CALLBACK, code_challenge_method: "S256" };
    expect("error" in (await oauth.checkAuthorize(base))).toBe(true);
    expect("error" in (await oauth.checkAuthorize({ ...base, code_challenge: pkce().challenge }))).toBe(false);
    expect("error" in (await oauth.checkAuthorize({ ...base, code_challenge: pkce().challenge, redirect_uri: "http://localhost:1/callback" }))).toBe(true);
    expect("error" in (await oauth.checkAuthorize({ ...base, code_challenge: pkce().challenge, client_id: "nope" }))).toBe(true);
  });
});

describe("tokens", () => {
  it("swaps a code once, with the right verifier", async () => {
    const s = await signIn(owner);
    await expect(oauth.exchangeCode({ code: s.code, verifier: pkce().verifier, clientId: client, redirectUri: CALLBACK })).rejects.toThrow();
    const s2 = await signIn(owner);
    const t = await oauth.exchangeCode({ code: s2.code, verifier: s2.verifier, clientId: client, redirectUri: CALLBACK });
    expect(t.token_type).toBe("Bearer");
    await expect(oauth.exchangeCode({ code: s2.code, verifier: s2.verifier, clientId: client, redirectUri: CALLBACK })).rejects.toThrow();
    const caller = await oauth.verifyAccessToken(t.access_token);
    expect(caller?.userId).toBe(owner);
    expect(await oauth.verifyAccessToken("not-a-token")).toBeNull();
  });

  it("rotates refresh tokens, and a reused one cuts the connection off", async () => {
    const s = await signIn(owner);
    const first = await oauth.exchangeCode({ code: s.code, verifier: s.verifier, clientId: client, redirectUri: CALLBACK });
    const second = await oauth.refreshTokens({ refreshToken: first.refresh_token, clientId: client });
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await oauth.verifyAccessToken(second.access_token)).not.toBeNull();
    await expect(oauth.refreshTokens({ refreshToken: first.refresh_token, clientId: client })).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await oauth.verifyAccessToken(second.access_token)).toBeNull();
  });

  it("stops working when someone stops being staff", async () => {
    const crew = await newUser("crew@example.com");
    await asAdmin((db) => db.query("update public.profiles set role = 'crew' where id = $1", [crew]));
    const s = await signIn(crew);
    const t = await oauth.exchangeCode({ code: s.code, verifier: s.verifier, clientId: client, redirectUri: CALLBACK });
    expect(await oauth.verifyAccessToken(t.access_token)).not.toBeNull();
    await asAdmin((db) => db.query("update public.profiles set role = 'client' where id = $1", [crew]));
    expect(await oauth.verifyAccessToken(t.access_token)).toBeNull();
  });

  it("can be disconnected from Settings", async () => {
    const s = await signIn(owner);
    const t = await oauth.exchangeCode({ code: s.code, verifier: s.verifier, clientId: client, redirectUri: CALLBACK });
    const caller = (await oauth.verifyAccessToken(t.access_token))!;
    expect((await oauth.listConnections()).some((c) => c.id === caller.grantId)).toBe(true);
    await oauth.revokeGrant(caller.grantId);
    expect(await oauth.verifyAccessToken(t.access_token)).toBeNull();
    expect((await oauth.listConnections()).some((c) => c.id === caller.grantId)).toBe(false);
  });
});

describe("the MCP server", () => {
  const call = async (method: string, params: Record<string, unknown> = {}, scope?: string) => {
    const s = await signIn(owner, pkce(), scope);
    const t = await oauth.exchangeCode({ code: s.code, verifier: s.verifier, clientId: client, redirectUri: CALLBACK });
    const caller = (await oauth.verifyAccessToken(t.access_token))!;
    return handleRpc({ jsonrpc: "2.0", id: 1, method, params }, caller, "https://jobs.example.com");
  };

  it("says hello and marks which tools change data", async () => {
    const init = (await call("initialize", { protocolVersion: "2025-06-18" }))!.result as { protocolVersion: string };
    expect(init.protocolVersion).toBe("2025-06-18");
    const list = (await call("tools/list"))!.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    expect(list.tools.map((t) => t.name)).toContain("get_my_list");
    const writers = list.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name).sort();
    expect(writers).toEqual(["add_to_my_list", "finish_email", "move_list_item", "set_item_done", "track_email"]);
    expect((await call("nope"))!.error?.code).toBe(-32601);
  });

  it("runs every tool", async () => {
    const out = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await call("tools/call", { name, arguments: args }))!.result as { isError: boolean; structuredContent: Record<string, unknown>; content: { text: string }[] };
      if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
      return r.structuredContent;
    };
    const mine = await out("get_my_list");
    expect((mine.today_and_overdue as { title: string }[]).map((t) => t.title)).toContain("Order trusses");
    expect((mine.no_date as { title: string }[]).map((t) => t.title)).toContain("Call the bank");
    expect(Array.isArray((await out("get_needs_attention")).items)).toBe(true);
    expect(((await out("list_jobs")).jobs as { name: string }[])[0].name).toBe("Hillside Duplex");
    const job = await out("get_job", { job: "hillside" });
    expect(((job.schedule as { now: { name: string }[] }).now)[0].name).toBe("Framing");
    expect(((await out("get_schedule", { job: "Hillside Duplex" })).tasks as unknown[]).length).toBe(1);
    expect(Array.isArray((await out("get_schedule_changes", { days: 30 })).changes)).toBe(true);
    expect(((await out("get_daily_logs")).logs as { work_done: string }[])[0].work_done).toBe("Set the sill plates");
    expect(((await out("search", { query: "truss" })).list_items as unknown[]).length).toBe(1);
  });

  it("ranks subs on the scorecard from real bids", async () => {
    await asAdmin(async (db) => {
      const a = (await db.query<{ id: string }>("insert into public.subs (name, trade, w9_received) values ('Pipe Pros', 'Plumbing', true) returning id")).rows[0].id;
      const b = (await db.query<{ id: string }>("insert into public.subs (name, trade) values ('Drip Co', 'Plumbing & Heating') returning id")).rows[0].id;
      for (const [due, low, high] of [["2026-01-01", 100000, 125000], ["2026-02-01", 50000, 52000]] as const) {
        const sc = (await db.query<{ id: string }>("insert into public.scopes (project_id, title, trade, status, bid_due) values ($1, 'Plumbing', 'Plumbing', 'bidding', $2) returning id", [jobId, due])).rows[0].id;
        await db.query("insert into public.scope_invites (scope_id, sub_id, sent_at) values ($1, $2, now() - interval '20 days'), ($1, $3, now() - interval '20 days')", [sc, a, b]);
        await db.query("insert into public.sub_bids (scope_id, sub_id, amount, submitted_at) values ($1, $2, $3, now() - interval '17 days'), ($1, $4, $5, now() - interval '15 days')", [sc, a, low, b, high]);
      }
    });
    const r = (await call("tools/call", { name: "get_sub_scorecard", arguments: { trade: "plumbing" } }))!.result as { isError: boolean; structuredContent: { trades: { trade: string; ranked: { sub: string; median_days_to_bid: number; avg_pct_above_low_bid: number; low_bid_count: number }[] }[] } };
    expect(r.isError).toBe(false);
    const t = r.structuredContent.trades[0];
    expect(t.trade).toBe("Plumbing");
    expect(t.ranked.map((x) => x.sub)).toEqual(["Pipe Pros", "Drip Co"]);
    expect(t.ranked[0]).toMatchObject({ median_days_to_bid: 3, low_bid_count: 2, avg_pct_above_low_bid: 0 });
    expect(t.ranked[1].avg_pct_above_low_bid).toBeCloseTo(14.5, 1);
    const one = (await call("tools/call", { name: "get_sub_scorecard", arguments: { sub: "drip" } }))!.result as { structuredContent: { subs: { sub: string }[] } };
    expect(one.structuredContent.subs[0].sub).toBe("Drip Co");
  });

  it("answers money, bid, sub and bill questions, read-only", async () => {
    const out = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await call("tools/call", { name, arguments: args }))!.result as { isError: boolean; structuredContent: Record<string, unknown>; content: { text: string }[] };
      if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
      return r.structuredContent;
    };
    const ids = await asAdmin(async (db) => {
      const one = async (sql: string, p: unknown[] = []) => (await db.query<{ id: string }>(sql, p)).rows[0].id;
      const hv = await one("insert into public.projects (name, status, square_feet, use_for_pricing) values ('Harbor Money', 'done', 16000, true) returning id");
      const small = await one("insert into public.projects (name, status, square_feet, use_for_pricing) values ('Small Money', 'done', 4000, true) returning id");
      await one("insert into public.projects (name, status, use_for_pricing) values ('No Sf Money', 'done', true) returning id");
      await db.query("insert into public.budget_lines (project_id, name, category, budgeted_cost, price, source) values ($1, 'Drywall', 'Drywall', 200000, 200000, 'manual')", [hv]);
      await db.query(
        `insert into public.cost_entries (project_id, category, amount, vendor) values
           ($1, 'Drywall', 160000, 'Glacier Drywall'), ($1, 'Drywall', 40000, 'Glacier Drywall'), ($1, 'Land & Closing', 400000, 'Title Co'),
           ($1, 'Loan Interest', 80000, 'Northrim'), ($2, 'Drywall', 60000, 'Glacier Drywall')`,
        [hv, small],
      );
      // Rental operations: kept on the job, left out of every number.
      await db.query(
        `insert into public.cost_entries (project_id, category, amount, vendor, cost_type) values
           ($1, 'Loan Interest', 900000, 'Northrim', 'not_job_cost'), ($1, 'After move-in', 3000, 'Rental Repairs Co', null),
           ($1, 'Drywall', 5000, 'Glacier Drywall', 'soft')`,
        [hv],
      );
      const good = await one("insert into public.subs (name, trade, w9_received, insurance_expires, workers_comp_exempt) values ('Glacier Drywall', 'Drywall', true, current_date + 400, true) returning id");
      await db.query("insert into public.documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, 'insurance', 'coi.pdf', 'application/pdf', 10, 'subs/g/coi.pdf')", [good]);
      const bad = await one("insert into public.subs (name, trade, w9_received, insurance_expires, workers_comp_exempt) values ('Late Paper Drywall', 'Drywall', false, current_date - 3, true) returning id");
      const sc = await one("insert into public.scopes (project_id, title, trade, status) values ($1, 'Drywall hang and finish', 'Drywall', 'awarded') returning id", [hv]);
      const item = await one("insert into public.scope_items (scope_id, label) values ($1, 'Texture') returning id", [sc]);
      await db.query("insert into public.scope_invites (scope_id, sub_id, response) values ($1, $2, 'will_bid'), ($1, $3, null)", [sc, good, bad]);
      const b1 = await one("insert into public.sub_bids (scope_id, sub_id, amount, status) values ($1, $2, 190000, 'awarded') returning id", [sc, good]);
      await one("insert into public.sub_bids (scope_id, sub_id, amount, status) values ($1, $2, 175000, 'not_selected') returning id", [sc, bad]);
      await db.query("insert into public.bid_item_answers (bid_id, item_id, answer) values ($1, $2, 'out')", [b1, item]);
      const c = await one("insert into public.subcontracts (project_id, scope_id, sub_id, title, amount, sign_required, sent_at) values ($1, $2, $3, 'Drywall', 190000, false, now()) returning id", [hv, sc, good]);
      await db.query("insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, amount, status) values ($1, $2, $3, 'G-1', 50000, 'submitted')", [c, good, hv]);
      return { hv };
    });

    const costs = await out("get_job_costs", { job: "Harbor Money" });
    expect(costs.totals).toMatchObject({ budget: 200000, spent: 685000 });
    const types = costs.by_cost_type as { cost_type: string; spent: number }[];
    expect(types.find((t) => t.cost_type === "Hard costs")!.spent).toBe(200000);
    expect(types.find((t) => t.cost_type === "Soft costs")!.spent).toBe(5000);
    expect(types.find((t) => t.cost_type === "Land")!.spent).toBe(400000);
    expect(types.find((t) => t.cost_type === "Interest")!.spent).toBe(80000);
    expect(costs.not_job_cost).toMatchObject({ spent: 903000, bills: 2 });
    const drywall = (costs.categories as { category: string; spent_per_sf: number; spent_by_type?: Record<string, number> }[]).find((c) => c.category === "Drywall")!;
    expect(drywall.spent_per_sf).toBe(12.81);
    expect(drywall.spent_by_type).toEqual({ "Hard costs": 200000, "Soft costs": 5000 });
    expect((costs.top_vendors as { vendor: string; total: number; bills: number }[])[0]).toEqual({ vendor: "Title Co", total: 400000, bills: 1 });

    const cmp = await out("compare_costs", { category: "dry" });
    const rows = cmp.jobs as { job: string; category_per_sf: number }[];
    expect(rows.find((r) => r.job.endsWith("Harbor Money"))!.category_per_sf).toBe(12.81);
    expect(rows.find((r) => r.job.endsWith("Small Money"))!.category_per_sf).toBe(15);
    expect(cmp.average_category_per_sf).toBe(13.91);
    expect((cmp.jobs_missing_square_feet as string[]).some((j) => j.endsWith("No Sf Money"))).toBe(true);
    // Homes and shops are averaged apart.
    await asAdmin(async (db) => {
      await db.query("update public.projects set project_type = 'Multifamily' where name = 'Harbor Money'");
      await db.query("update public.projects set project_type = 'Office Warehouse' where name = 'Small Money'");
    });
    const apart = await out("compare_costs", { category: "dry" });
    expect(apart.average_category_per_sf).toBeNull();
    const kinds = apart.averages_by_kind as { kind: string; average_category_per_sf: number | null }[];
    expect(kinds.find((k) => k.kind === "Homes")!.average_category_per_sf).toBe(12.81);
    expect(kinds.find((k) => k.kind === "Commercial and shops")!.average_category_per_sf).toBe(15);
    // "Construction" is the name used before December 2026: hard + soft costs.
    const construction = await out("compare_costs", { cost_type: "Construction" });
    const hvRow = (construction.jobs as { job: string; total: number; hard_cost_per_sf: number }[]).find((r) => r.job.endsWith("Harbor Money"))!;
    expect(hvRow.total).toBe(205000);
    expect(hvRow.hard_cost_per_sf).toBe(12.5);
    const interest = await out("compare_costs", { cost_type: "Interest" });
    expect((interest.jobs as { job: string; total: number }[]).find((r) => r.job.endsWith("Harbor Money"))!.total).toBe(80000);
    const listed = await out("list_jobs", { status: "all" });
    expect(Number((listed.jobs as { name: string; spent: unknown }[]).find((j) => j.name === "Harbor Money")!.spent)).toBe(685000);

    const bids = await out("get_bids", { job: "Harbor Money", trade: "dry" });
    const pkg = (bids.packages as Record<string, unknown>[])[0];
    expect(pkg.spread).toEqual({ low: 175000, high: 190000 });
    expect((pkg.bids as { sub: string; left_out: string[]; per_sf: number }[]).find((b) => b.sub === "Glacier Drywall")).toMatchObject({ left_out: ["Texture"], per_sf: 11.88 });
    expect(pkg.awarded).toEqual([{ sub: "Glacier Drywall", contract: 190000, signed: false }]);
    expect((pkg.invited as { sub: string; answer: string | null }[]).find((i) => i.sub === "Glacier Drywall")!.answer).toBe("Will bid");

    const subs = await out("get_subs", { trade: "drywall", problems_only: true });
    expect((subs.subs as { name: string }[]).map((s) => s.name)).toEqual(["Late Paper Drywall"]);
    expect(((subs.subs as { paperwork_missing: string[] }[])[0].paperwork_missing).join(" ")).toMatch(/expired.*W-9/);
    const glacier = ((await out("get_subs", { name: "glacier" })).subs as Record<string, unknown>[])[0];
    expect(glacier).toMatchObject({ contracts: 190000, billed: 50000, paid: 0, waiting_to_be_paid: 50000, jobs: 1 });

    const bills = await out("get_bills", { status: "to_approve", job: "Harbor Money" });
    expect(bills).toMatchObject({ count: 1, total: 50000 });
    expect((bills.bills as { status: string; invoice_no: string }[])[0]).toMatchObject({ status: "To approve", invoice_no: "G-1" });
    expect((await out("get_bills", { status: "paid" })).count).toBe(0);
    // Once a bill is in QuickBooks, an AI must not learn from us whether it was paid (Intuit's rule).
    const { rows: g1 } = await asAdmin((db) => db.query<{ id: string }>("select id from public.sub_invoices where invoice_no = 'G-1'"));
    await asAdmin(async (db) => {
      await db.query("alter table public.sub_invoices disable trigger user");
      await db.query("update public.sub_invoices set status = 'paid', paid_date = '2026-12-20', paid_ref = '9041' where id = $1", [g1[0].id]);
      await db.query("insert into public.qbo_links (entity, local_id, qbo_id) values ('sub_invoice', $1, '77')", [g1[0].id]);
    });
    expect((await out("get_bills", { status: "paid" })).count).toBe(0);
    const inQb = await out("get_bills", { status: "in_quickbooks" });
    expect((inQb.bills as Record<string, unknown>[])[0]).toMatchObject({ invoice_no: "G-1", status: "In QuickBooks", paid_date: null, paid_ref: null, waiver_status: null });
    expect(JSON.stringify(await out("get_bills", { status: "all" }))).not.toMatch(/9041|2026-12-20/);
    expect(((await out("get_subs", { name: "glacier" })).subs as Record<string, unknown>[])[0]).toMatchObject({ paid: 0, waiting_to_be_paid: 0, in_quickbooks: 50000 });
    // Imported by hand, so "paid" was typed in here: not QuickBooks data.
    await asAdmin((db) => db.query("update public.qbo_links set qbo_id = 'csv' where local_id = $1", [g1[0].id]));
    expect((await out("get_bills", { status: "paid" })).count).toBe(1);
    await asAdmin(async (db) => {
      await db.query("delete from public.qbo_links where local_id = $1", [g1[0].id]);
      await db.query("update public.sub_invoices set status = 'submitted', paid_date = null, paid_ref = null where id = $1", [g1[0].id]);
      await db.query("alter table public.sub_invoices enable trigger user");
    });
    const bad = (await call("tools/call", { name: "get_bills", arguments: { status: "nope" } }))!.result as { isError: boolean };
    expect(bad.isError).toBe(true);
    void ids;
  });

  it("explains a bad job name instead of failing", async () => {
    const r = (await call("tools/call", { name: "get_job", arguments: { job: "no such job" } }))!.result as { isError: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/No job matches/);
  });

  it("writes every call to the audit log", async () => {
    const { rows } = await asAdmin((db) => db.query<{ n: number }>("select count(*)::int as n from public.mcp_audit"));
    expect(rows[0].n).toBeGreaterThan(5);
  });
});

describe("list changes from Claude", () => {
  const WRITE = "jobs:read list:write";
  const REF = "aibo://task/u123";
  type Out = { isError: boolean; structuredContent: Record<string, unknown>; content: { text: string }[] };
  let caller: Awaited<ReturnType<typeof oauth.verifyAccessToken>>;
  let readOnly: Awaited<ReturnType<typeof oauth.verifyAccessToken>>;

  beforeAll(async () => {
    for (const [scope, set] of [[WRITE, (c: typeof caller) => (caller = c)], [undefined, (c: typeof caller) => (readOnly = c)]] as const) {
      const s = await signIn(owner, pkce(), scope);
      const t = await oauth.exchangeCode({ code: s.code, verifier: s.verifier, clientId: client, redirectUri: CALLBACK });
      set(await oauth.verifyAccessToken(t.access_token));
    }
  });
  const run = async (name: string, args: Record<string, unknown>, who = caller) =>
    (await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, who!, "https://jobs.example.com"))!.result as Out;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const r = await run(name, args);
    if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
    return r.structuredContent as { status: string; item: Record<string, unknown> } & Record<string, unknown>;
  };

  it("grants list changes only when asked, and refuses them on a read-only connection", async () => {
    expect(oauth.canWriteList(caller!.scope)).toBe(true);
    expect(oauth.canWriteList(readOnly!.scope)).toBe(false);
    const r = await run("add_to_my_list", { title: "Should not land" }, readOnly);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/can only read/);
    const { rows } = await asAdmin((db) => db.query("select 1 from public.todos where title = 'Should not land'"));
    expect(rows.length).toBe(0);
  });

  it("adds an item on a job, once per ref", async () => {
    const a = await ok("add_to_my_list", { title: "Line out IT room materials", job: "Hillside", due_date: "2026-12-30", ref: REF });
    expect(a.status).toBe("added");
    expect(a.item).toMatchObject({ job: "Hillside Duplex", due_date: "2026-12-30", source: "claude", ref: REF, done: false });
    const again = await ok("add_to_my_list", { title: "Something else", ref: REF });
    expect(again.status).toBe("already_linked");
    expect(again.item.id).toBe(a.item.id);
  });

  it("links an item that's already on the list instead of adding a copy", async () => {
    const r = await ok("add_to_my_list", { title: "order TRUSSES", job: "Hillside Duplex", ref: "aibo://task/u456" });
    expect(r.status).toBe("linked_existing");
    expect(r.item).toMatchObject({ title: "Order trusses", ref: "aibo://task/u456" });
    const g = await ok("add_to_my_list", { title: "Return carpet squares", job: "general" });
    expect(g.status).toBe("added");
    expect(g.item.job).toBe("General");
  });

  it("marks done and not done, by ref, with who did it", async () => {
    const d = await ok("set_item_done", { ref: REF });
    expect(d.status).toBe("done");
    expect(d.item.done_by).toBe("Owner (via Claude)");
    expect((await ok("set_item_done", { ref: REF })).status).toBe("unchanged");
    expect((await ok("set_item_done", { ref: REF, done: false })).item.done).toBe(false);
  });

  it("moves an item's day, due date and job, and only what's given", async () => {
    const m = await ok("move_list_item", { ref: REF, planned_for: "2026-12-22", job: "general" });
    expect(m.item).toMatchObject({ planned_for: "2026-12-22", due_date: "2026-12-30", job: "General" });
    const c = await ok("move_list_item", { ref: REF, due_date: "none" });
    expect(c.item).toMatchObject({ planned_for: "2026-12-22", due_date: null });
    expect((await run("move_list_item", { ref: REF })).isError).toBe(true);
  });

  it("finds items by ref and says which refs have none", async () => {
    const f = (await run("find_list_items", { refs: [REF, "aibo://task/nope"] }, readOnly)).structuredContent as { items: { ref: string }[]; not_found: string[] };
    expect(f.items.map((i) => i.ref)).toEqual([REF]);
    expect(f.not_found).toEqual(["aibo://task/nope"]);
  });

  it("won't touch an item assigned to a sub", async () => {
    const { rows } = await asAdmin(async (db) => {
      const sub = await db.query<{ id: string }>("insert into public.subs (name) values ('Acme Framing') returning id");
      return db.query<{ id: string }>("insert into public.todos (title, assigned_sub_id) values ('Sub punch', $1) returning id", [sub.rows[0].id]);
    });
    const r = await run("set_item_done", { id: rows[0].id });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/assigned to a sub/);
  });
});

describe("My list", () => {
  it("leaves sub items off and carries over past-due ones", () => {
    const today = "2026-12-11";
    const r = myList(
      [
        { title: "a", planned_for: "2026-12-10", due_date: null, assigned_sub_id: null },
        { title: "b", planned_for: null, due_date: "2026-12-11", assigned_sub_id: null },
        { title: "c", planned_for: null, due_date: "2026-12-10", assigned_sub_id: "s1" },
        { title: "d", planned_for: "2026-12-20", due_date: null, assigned_sub_id: null },
        { title: "e", planned_for: null, due_date: null, assigned_sub_id: null },
      ],
      today,
    );
    expect(r.list.map((t) => t.title)).toEqual(["a", "b"]);
    expect(r.carried.map((t) => t.title)).toEqual(["a"]);
    expect(r.upcoming.map((t) => t.title)).toEqual(["d"]);
    expect(r.someday.map((t) => t.title)).toEqual(["e"]);
  });
});
