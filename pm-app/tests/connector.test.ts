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

async function signIn(userId: string, p = pkce()) {
  const req = await oauth.checkAuthorize({
    response_type: "code", client_id: client, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: "xyz",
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
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const s = await signIn(owner);
    const t = await oauth.exchangeCode({ code: s.code, verifier: s.verifier, clientId: client, redirectUri: CALLBACK });
    const caller = (await oauth.verifyAccessToken(t.access_token))!;
    return handleRpc({ jsonrpc: "2.0", id: 1, method, params }, caller, "https://jobs.example.com");
  };

  it("says hello and lists read-only tools", async () => {
    const init = (await call("initialize", { protocolVersion: "2025-06-18" }))!.result as { protocolVersion: string };
    expect(init.protocolVersion).toBe("2025-06-18");
    const list = (await call("tools/list"))!.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    expect(list.tools.map((t) => t.name)).toContain("get_my_list");
    expect(list.tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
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
