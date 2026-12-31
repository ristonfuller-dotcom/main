// The Outlook link against stand-ins for Microsoft and Claude: signing in, what the
// hourly check puts on the list, and what stays off it. All mail here is made up.
import http from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

type Mail = { id: string; conversationId: string; subject: string; from: string; to: string; at: string; body: string; folder?: string; draft?: boolean; headers?: { name: string; value: string }[] };
type Ask = { today: string; tracked: { state: string; title: string } | null; messages: { mine: boolean; text: string }[]; subject: string };

const ME = "owner@example.com";
let mail: Mail[] = [];
let answer: (a: Ask) => Record<string, unknown> | number = () => ({});
let tokenReply: { status: number; body: Record<string, unknown> };
let graphStatus = 200;
const asks: Ask[] = [];
const graphCalls: { method: string; auth: string }[] = [];
const tokenBodies: URLSearchParams[] = [];

const person = (a: string) => ({ emailAddress: { name: a.split("@")[0], address: a } });
const shape = (m: Mail) => ({
  id: m.id, conversationId: m.conversationId, subject: m.subject, from: person(m.from), toRecipients: [person(m.to)], ccRecipients: [], receivedDateTime: m.at,
  isDraft: !!m.draft, parentFolderId: m.folder ?? "job-folder", webLink: `https://outlook.example.com/${m.id}`, uniqueBody: { content: m.body }, internetMessageHeaders: m.headers ?? [],
});

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const url = new URL(req.url!, "http://x");
    if (url.pathname.endsWith("/token")) {
      tokenBodies.push(new URLSearchParams(raw));
      return send(tokenReply.status, tokenReply.body);
    }
    if (url.pathname === "/v1/messages") {
      const ask = JSON.parse(JSON.parse(raw).messages[0].content) as Ask;
      asks.push(ask);
      const a = answer(ask);
      if (typeof a === "number") return send(a, { type: "error", error: { type: "api_error", message: "no" } });
      const { stop = "end_turn", ...reading } = a;
      return send(200, {
        id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200 },
        content: [{ type: "text", text: JSON.stringify({ decision: "nothing", property_management: false, personal: false, title: "", who: "", details: "", due_date: "", job_number: 0, ...reading }) }],
      });
    }
    graphCalls.push({ method: req.method!, auth: req.headers.authorization ?? "" });
    if (graphStatus !== 200) return send(graphStatus, { error: { message: "no" } });
    if (url.pathname === "/v1.0/me") return send(200, { id: "ms-1", mail: ME, userPrincipalName: ME });
    const folder = /mailFolders\/(\w+)/.exec(url.pathname)?.[1];
    if (folder) return send(200, { id: folder });
    const filter = url.searchParams.get("$filter")!;
    const since = /receivedDateTime ge (\S+)/.exec(filter)?.[1];
    const conv = /conversationId eq '(.+)'/.exec(filter)?.[1];
    const all = mail.filter((m) => (since ? Date.parse(m.at) >= Date.parse(since) : m.conversationId === conv)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    // Two a page, so following "next page" is tested too.
    const skip = Number(url.searchParams.get("$skip") ?? 0);
    url.searchParams.set("$skip", String(skip + 2));
    return send(200, { value: all.slice(skip, skip + 2).map(shape), ...(all.length > skip + 2 ? { "@odata.nextLink": `${process.env.MS_GRAPH_BASE_URL}${url.pathname}${url.search}` } : {}) });
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
Object.assign(process.env, {
  MS_LOGIN_BASE_URL: base, MS_GRAPH_BASE_URL: base, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "test",
  MS_TENANT_ID: "tenant", MS_CLIENT_ID: "app", MS_CLIENT_SECRET: "secret-one", MS_REDIRECT_URI: "https://jobs.example.com/outlook/callback",
});

const { asAdmin, asUser } = await import("@/lib/local/db");
const { todayLocal } = await import("@/lib/format");
const { authorizeUrl, graph, saveOutlook } = await import("@/lib/outlook");
const { checkMailbox, isBulk, outlookStatus } = await import("@/lib/outlook-check");

let owner = "";
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
let n = 0;
const add = (conversationId: string, o: Partial<Mail> = {}) => mail.push({ id: `m${++n}`, conversationId, subject: `About ${conversationId}`, from: "pat@agency.example.com", to: ME, at: ago(60), body: "Please send the contract.", ...o });
const sent = (conversationId: string, o: Partial<Mail> = {}) => add(conversationId, { from: ME, to: "pat@agency.example.com", folder: "sentitems", ...o });
const items = async () =>
  (await asAdmin((db) => db.query<Record<string, string | null>>("select email_key, title, email_state, due_date::text, link, contact, waiting_for, owner_id, email_user, done_at, done_by_name from public.waiting_items where email_key is not null order by email_key"))).rows;
const sql = (q: string, p: unknown[] = []) => asAdmin((db) => db.query<Record<string, unknown>>(q, p));
const goodToken = { status: 200, body: { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: "User.Read Mail.Read" } };
const toAnswer = { decision: "answer", title: "Send the agency the contract", who: "Pat, Water Agency", details: "They asked for the contract." };

beforeAll(async () => {
  const { rows } = await sql("insert into auth.users (email) values ($1) returning id", [ME]);
  owner = rows[0].id as string;
  await sql("update public.profiles set role = 'owner', full_name = 'Owner' where id = $1", [owner]);
  // Someone else has to be an owner before this one can stop being it.
  const other = (await sql("insert into auth.users (email) values ('partner@example.com') returning id")).rows[0].id;
  await sql("update public.profiles set role = 'owner' where id = $1", [other]);
  await sql("insert into public.projects (name, status) values ('Shop building', 'active')");
}, 60000);
afterAll(() => void server.close());

beforeEach(async () => {
  mail = [];
  asks.length = graphCalls.length = tokenBodies.length = 0;
  graphStatus = 200;
  tokenReply = goodToken;
  answer = () => toAnswer;
  process.env.OUTLOOK_MONTHLY_CAP_USD = "10";
  await sql("delete from public.waiting_items");
  await sql("delete from public.outlook_connections");
  await sql("delete from public.outlook_seen");
  await sql("delete from public.outlook_ai_calls");
  await saveOutlook(owner, "code");
  graphCalls.length = 0;
});

describe("signing in", () => {
  it("asks Microsoft only to read", () => {
    expect(new URL(authorizeUrl("s")).searchParams.get("scope")).toBe("offline_access User.Read Mail.Read");
  });

  it("saves the sign-in locked, where no signed-in person can read it", async () => {
    const [row] = (await sql("select * from public.outlook_connections")).rows;
    expect(JSON.stringify(row)).not.toMatch(/access-1|refresh-1/);
    const seen = await asUser(owner, (tx) => tx.query("select * from public.outlook_connections")).then((r) => r.rows.length, () => 0);
    expect(seen).toBe(0);
  });

  it("refuses a sign-in that could change or send mail, or can't read it", async () => {
    tokenReply = { status: 200, body: { ...goodToken.body, scope: "User.Read Mail.Read Mail.Send" } };
    await expect(saveOutlook(owner, "c")).rejects.toThrow("more than reading");
    tokenReply = { status: 200, body: { ...goodToken.body, scope: "User.Read" } };
    await expect(saveOutlook(owner, "c")).rejects.toThrow("didn't allow reading");
  });

  it("renews a sign-in that's running out and keeps the new one", async () => {
    await sql("update public.outlook_connections set access_expires_at = now() - interval '1 minute'");
    tokenReply = { status: 200, body: { ...goodToken.body, access_token: "access-2", refresh_token: "refresh-2" } };
    await checkMailbox(owner);
    expect(tokenBodies.at(-1)!.get("refresh_token")).toBe("refresh-1");
    expect(graphCalls.every((c) => c.auth === "Bearer access-2")).toBe(true);
    await sql("update public.outlook_connections set access_expires_at = now() - interval '1 minute'");
    await checkMailbox(owner);
    expect(tokenBodies.at(-1)!.get("refresh_token")).toBe("refresh-2");
  });

  it("says to sign in again when Microsoft ended it, and to replace the key when that ran out", async () => {
    await sql("update public.outlook_connections set access_expires_at = now() - interval '1 minute'");
    tokenReply = { status: 400, body: { error: "invalid_grant" } };
    expect(await checkMailbox(owner)).toEqual({ status: "stopped", problem: "sign_in" });
    expect((await outlookStatus(owner))!.problem).toBe("sign_in");
    tokenReply = { status: 401, body: { error: "invalid_client" } };
    expect(await checkMailbox(owner)).toEqual({ status: "stopped", problem: "key" });
    tokenReply = goodToken;
    await saveOutlook(owner, "code");
    expect((await outlookStatus(owner))!.problem).toBeNull();
  });

  it("never sends the sign-in to another address", async () => {
    await expect(graph("t", "https://evil.example.com/v1.0/me")).rejects.toThrow();
  });
});

describe("the hourly check", () => {
  it("puts an email to answer on the list, with facts from the email itself", async () => {
    add("a");
    answer = () => ({ ...toAnswer, due_date: todayLocal(3), job_number: 999999 });
    expect(await checkMailbox(owner)).toEqual({ status: "checked", read: 1, changed: 1 });
    expect(await items()).toEqual([
      expect.objectContaining({
        email_key: "a", title: "Send the agency the contract", email_state: "answer", due_date: todayLocal(3), link: `https://outlook.example.com/m${n}`,
        contact: "pat@agency.example.com", waiting_for: "Pat, Water Agency", owner_id: owner, email_user: owner, done_at: null,
      }),
    ]);
    expect(graphCalls.every((c) => c.method === "GET")).toBe(true);
    expect((await outlookStatus(owner))).toMatchObject({ problem: null, checking: false });
  });

  it("reads each conversation once until something new comes in", async () => {
    for (const c of ["a", "b", "c"]) add(c);
    await checkMailbox(owner);
    expect(asks).toHaveLength(3);
    await checkMailbox(owner);
    expect(asks).toHaveLength(3);
    sent("a", { at: ago(5), body: "I'll get it to you." });
    answer = () => ({ ...toAnswer, decision: "promised" });
    await checkMailbox(owner);
    expect(asks).toHaveLength(4);
    expect(asks[3].tracked).toEqual({ state: "answer", title: "Send the agency the contract" });
    expect(asks[3].messages.map((m) => m.mine)).toEqual([false, true]);
    expect((await items())[0].email_state).toBe("promised");
  });

  it("checks it off once the answer is sent, and brings it back if they write again", async () => {
    add("a");
    await checkMailbox(owner);
    sent("a", { at: ago(5), body: "Contract attached." });
    answer = () => ({ decision: "settled", details: "The contract was sent." });
    await checkMailbox(owner);
    expect((await items())[0]).toMatchObject({ done_by_name: "Outlook check (via Claude)", done_at: expect.any(String) });
    add("a", { at: new Date(Date.now() + 60_000).toISOString(), body: "One page is missing." });
    answer = () => ({ ...toAnswer, title: "Send the missing page" });
    await checkMailbox(owner);
    expect((await items())[0]).toMatchObject({ title: "Send the missing page", done_at: null });
  });

  it("keeps property management and personal mail off, unless property management is wanted", async () => {
    add("lease");
    add("family");
    answer = (a) => ({ ...toAnswer, property_management: a.subject.includes("lease"), personal: a.subject.includes("family") });
    await checkMailbox(owner);
    expect(await items()).toEqual([]);
    await sql("update public.outlook_connections set skip_property = false");
    add("lease", { at: ago(1) });
    await checkMailbox(owner);
    expect((await items()).map((i) => i.email_key)).toEqual(["lease"]);
  });

  it("never sends newsletters, drafts, junk or deleted mail to Claude", async () => {
    add("news", { headers: [{ name: "List-Unsubscribe", value: "<https://x>" }] });
    add("draft", { draft: true });
    add("junk", { folder: "junkemail" });
    add("gone", { folder: "deleteditems" });
    await checkMailbox(owner);
    expect(asks).toHaveLength(0);
    expect(isBulk({ internetMessageHeaders: [{ name: "Auto-Submitted", value: "auto-generated" }] })).toBe(false);
    expect(isBulk({ internetMessageHeaders: [{ name: "Auto-Submitted", value: "auto-replied" }] })).toBe(true);
  });

  it("leaves a deleted item off until a newer email comes", async () => {
    add("a");
    await checkMailbox(owner);
    await asUser(owner, (tx) => tx.query("delete from public.waiting_items where email_key = 'a'"));
    await sql("update public.outlook_connections set read_through = now() - interval '3 days'");
    await checkMailbox(owner);
    expect(await items()).toEqual([]);
    add("a", { at: new Date(Date.now() + 60_000).toISOString() });
    await checkMailbox(owner);
    expect(await items()).toHaveLength(1);
  });

  it("drops a made-up due date", async () => {
    add("a");
    answer = () => ({ ...toAnswer, due_date: "2020-01-01" });
    await checkMailbox(owner);
    expect((await items())[0].due_date).toBe(todayLocal(1));
  });
});

describe("when something goes wrong", () => {
  it("picks up where it stopped after Claude or Microsoft fails", async () => {
    add("a");
    answer = () => 500;
    expect(await checkMailbox(owner)).toEqual({ status: "stopped", problem: "error" });
    answer = () => toAnswer;
    graphStatus = 503;
    expect(await checkMailbox(owner)).toEqual({ status: "stopped", problem: "error" });
    graphStatus = 200;
    await checkMailbox(owner);
    expect(await items()).toHaveLength(1);
    expect((await outlookStatus(owner))!.problem).toBeNull();
  });

  it("stops at the monthly cap, says so, and carries on later", async () => {
    add("a");
    await sql("insert into public.outlook_ai_calls (user_id, cost_cents) values ($1, 995)", [owner]);
    expect(await checkMailbox(owner)).toEqual({ status: "stopped", problem: "cap" });
    expect(asks).toHaveLength(0);
    await sql("update public.outlook_ai_calls set at = now() - interval '40 days'");
    await checkMailbox(owner);
    expect(await items()).toHaveLength(1);
    // 1,000 tokens in and 200 out, not the amount held back.
    expect(Number((await sql("select cost_cents from public.outlook_ai_calls where at > now() - interval '1 day'")).rows[0].cost_cents)).toBeCloseTo(0.8);
  });

  it("puts an email Claude can't sort in front of the person after three tries", async () => {
    add("a");
    answer = () => ({ stop: "refusal" });
    await checkMailbox(owner);
    await checkMailbox(owner);
    expect(await items()).toEqual([]);
    await checkMailbox(owner);
    expect((await items())[0]).toMatchObject({ title: "Read the email: About a", email_state: "answer" });
    await checkMailbox(owner);
    expect(asks).toHaveLength(3);
  });

  it("runs one check of a mailbox at a time, and none for someone who isn't an owner anymore", async () => {
    await sql("update public.outlook_connections set checking_since = now()");
    expect(await checkMailbox(owner)).toEqual({ status: "busy" });
    await sql("update public.outlook_connections set checking_since = null");
    await sql("update public.profiles set role = 'crew' where id = $1", [owner]);
    expect(await checkMailbox(owner)).toEqual({ status: "busy" });
    await sql("update public.profiles set role = 'owner' where id = $1", [owner]);
  });
});
