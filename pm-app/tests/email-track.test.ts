// Tracked emails: one item per conversation, who sees it, and what a repeat
// check of the mailbox may and may not change.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const { todayLocal } = await import("@/lib/format");
const { TOOLS } = await import("@/lib/mcp/tools");

let owner = "";
let crew = "";
let partner = "";

async function newStaff(email: string, role: string): Promise<string> {
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]));
  await asAdmin((db) => db.query("update public.profiles set role = $2, full_name = $3 where id = $1", [rows[0].id, role, email.split("@")[0]]));
  return rows[0].id;
}

type Out = { status: string; item: { id: string; title: string; state: string; due_date: string; done: boolean; owner: string } };
const run = <T = Out>(name: string, args: Record<string, unknown> = {}, userId = owner) =>
  TOOLS.find((t) => t.name === name)!.run(args, { userId, origin: "https://jobs.example.com", who: "Owner" }) as Promise<T>;

const mail = (o: Record<string, unknown> = {}) => ({
  conversation_id: "conv-1", state: "promised", title: "Send the agency the operator contract", from: "Pat Doe, Water Agency",
  last_message_at: "2026-12-18T01:08:53Z", email_link: "https://mail.example.com/1", ...o,
});
const openRows = async (userId: string) =>
  (await asUser(userId, (tx) => tx.query<{ id: string }>("select id from public.waiting_items where email_key is not null"))).rows.length;

beforeAll(async () => {
  owner = await newStaff("owner@example.com", "owner");
  crew = await newStaff("crew@example.com", "crew");
  partner = await newStaff("partner@example.com", "owner");
}, 60000);

describe("tracking a conversation", () => {
  it("adds it once, for the person whose mailbox it is, due tomorrow", async () => {
    const a = await run("track_email", mail());
    expect(a.status).toBe("added");
    expect(a.item).toMatchObject({ state: "promised", owner: "owner", due_date: todayLocal(1), done: false });
    expect((await run("track_email", mail({ title: "Other words" }))).status).toBe("already_tracked");
    expect((await run<{ open: unknown[] }>("get_tracked_emails")).open).toHaveLength(1);
  });

  it("keeps what people changed until the conversation moves", async () => {
    await asAdmin((db) => db.query("update public.waiting_items set due_date = '2027-01-15', title = 'My words' where email_key = 'conv-1'"));
    expect((await run("track_email", mail())).item).toMatchObject({ title: "My words", due_date: "2027-01-15" });
    expect((await run("track_email", mail({ state: "answer", last_message_at: "2026-12-01T00:00:00Z" }))).status).toBe("already_tracked");
    const b = await run("track_email", mail({ state: "their_turn", title: "Agency to confirm", last_message_at: "2026-12-19T01:00:00Z" }));
    expect(b.status).toBe("updated");
    expect(b.item).toMatchObject({ title: "Agency to confirm", state: "their_turn", due_date: todayLocal(5) });
  });

  it("only brings back a finished one when a newer message comes in", async () => {
    expect((await run("finish_email", { conversation_id: "conv-1", note: "Agency said it's settled" })).item.done).toBe(true);
    expect((await run("track_email", mail({ last_message_at: "2026-12-19T02:00:00Z", state: "answer" }))).status).toBe("already_done");
    const later = new Date(Date.now() + 60000).toISOString();
    const c = await run("track_email", mail({ last_message_at: later, state: "answer", title: "Answer the agency again" }));
    expect(c.status).toBe("reopened");
    expect(c.item.done).toBe(false);
  });

  it("ties an email to an item already on the list, keeping its words", async () => {
    const id = (await asAdmin((db) => db.query<{ id: string }>("insert into public.waiting_items (title, owner_id, due_date) values ('Get the water right', $1, '2027-02-01') returning id", [owner]))).rows[0].id;
    const t = await run("track_email", mail({ conversation_id: "conv-2", item_id: id }));
    expect(t.status).toBe("tied_to_item");
    expect(t.item).toMatchObject({ id, title: "Get the water right", due_date: "2027-02-01" });
    await expect(run("track_email", mail({ conversation_id: "conv-3", item_id: id }))).rejects.toThrow("another email");
  });

  it("refuses bad input", async () => {
    await expect(run("track_email", mail({ conversation_id: "x", state: "maybe" }))).rejects.toThrow("state must be");
    await expect(run("track_email", mail({ conversation_id: "x", last_message_at: "2026-12-18 01:08" }))).rejects.toThrow("last_message_at");
    await expect(run("track_email", mail({ conversation_id: "x", email_link: "javascript:alert(1)" }))).rejects.toThrow("https");
    await expect(run("finish_email", { conversation_id: "x", note: "n" })).rejects.toThrow("No tracked email");
  });
});

describe("who sees an email item", () => {
  it("the person whose mailbox it is, and whoever it's handed to, history included", async () => {
    expect(await openRows(owner)).toBe(2);
    expect(await openRows(crew)).toBe(0);
    // Another owner doesn't see it either.
    expect(await openRows(partner)).toBe(0);
    const notes = () => asUser(crew, (tx) => tx.query("select id from public.waiting_item_notes")).then((r) => r.rows.length);
    expect(await notes()).toBe(0);
    await asUser(owner, (tx) => tx.query("update public.waiting_items set owner_id = $1 where email_key = 'conv-2'", [crew]));
    expect(await openRows(crew)).toBe(1);
    expect(await notes()).toBeGreaterThan(0);
    // It's still theirs to see after handing it over, and crew can pass it back.
    expect(await openRows(owner)).toBe(2);
    await asUser(crew, (tx) => tx.query("update public.waiting_items set owner_id = $1 where email_key = 'conv-2'", [owner]));
    expect(await openRows(owner)).toBe(2);
    expect(await openRows(crew)).toBe(1);
    expect(await openRows(partner)).toBe(0);
  });

  it("still shows crew the items that aren't emails", async () => {
    await asAdmin((db) => db.query("insert into public.waiting_items (title) values ('Call the borough')"));
    const seen = await asUser(crew, (tx) => tx.query<{ title: string }>("select title from public.waiting_items where email_key is null"));
    expect(seen.rows.map((r) => r.title)).toEqual(["Call the borough"]);
  });

  it("does not tell crew about someone else's conversation", async () => {
    await expect(run("track_email", mail(), crew)).rejects.toThrow("already being tracked");
  });
});
