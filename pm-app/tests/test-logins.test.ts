// Test logins: the owner can look through their own Test Sub / Test Owner without signing
// out, and nobody else can use that to become someone else.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const { pg } = vi.hoisted(() => ({ pg: { current: null as unknown as PGlite } }));
vi.mock("@/lib/local/db", () => ({ asAdmin: (fn: (db: PGlite) => unknown) => fn(pg.current) }));

import { signSession, signFor, readFor, readSession } from "@/lib/local/session";
import { effectiveUser, readViewAs, signViewAs } from "@/lib/local/view-as";
import { isOwnerAlias } from "@/lib/local/view-as";
import { registerTestLogin } from "@/lib/test-logins";

const OWNER = "00000000-0000-0000-0000-00000000000a";
const CREW = "00000000-0000-0000-0000-00000000000b";
const TSUB = "00000000-0000-0000-0000-00000000000c";
const REALSUB = "00000000-0000-0000-0000-00000000000d";
const TCLIENT = "00000000-0000-0000-0000-00000000000e";

const SUBREC = "00000000-0000-0000-0000-0000000000a1";
const REALREC = "00000000-0000-0000-0000-0000000000a2";
const CLIREC = "00000000-0000-0000-0000-0000000000a3";

beforeAll(async () => {
  process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
  pg.current = new PGlite();
  await pg.current.exec(`
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text);
    create table public.profiles (id uuid primary key, role text not null, sub_id uuid, client_id uuid);
    create table public.subs (id uuid primary key, email text);
    create table public.clients (id uuid primary key, email text);
    create table public.test_logins (kind text primary key, user_id uuid not null unique, record_id uuid not null, added_by uuid not null, added_at timestamptz not null default now());
    insert into auth.users values ('${OWNER}', 'boss@example.com'), ('${CREW}', 'crew@example.com'),
      ('${TSUB}', 'boss+testsub@example.com'), ('${REALSUB}', 'real@sub.com'), ('${TCLIENT}', 'boss+testowner@example.com');
    insert into public.subs values ('${SUBREC}', 'boss+testsub@example.com'), ('${REALREC}', 'real@sub.com');
    insert into public.clients values ('${CLIREC}', 'boss+testowner@example.com');
    insert into public.profiles values
      ('${OWNER}', 'owner', null, null), ('${CREW}', 'crew', null, null),
      ('${TSUB}', 'sub', '${SUBREC}', null), ('${REALSUB}', 'sub', '${REALREC}', null),
      ('${TCLIENT}', 'client', null, '${CLIREC}');
    insert into public.test_logins (kind, user_id, record_id, added_by) values ('sub', '${TSUB}', '${SUBREC}', '${OWNER}'), ('client', '${TCLIENT}', '${CLIREC}', '${OWNER}');`);
});

describe("test login cookie", () => {
  it("lets the owner look through a registered test login", async () => {
    expect(await effectiveUser(OWNER, signViewAs(OWNER, TSUB))).toEqual({ id: TSUB, kind: "sub" });
    expect(await effectiveUser(OWNER, signViewAs(OWNER, TCLIENT))).toEqual({ id: TCLIENT, kind: "client" });
  });

  it("does nothing for anyone but the owner it was made for", async () => {
    const cookie = signViewAs(OWNER, TSUB);
    // Someone else's sign-in with the owner's cookie copied in: ignored.
    expect(await effectiveUser(CREW, cookie)).toBeNull();
    expect(await effectiveUser(TSUB, cookie)).toBeNull();
    // Crew making their own cookie (if they could sign one): not the owner, ignored.
    expect(await effectiveUser(CREW, signViewAs(CREW, TSUB))).toBeNull();
  });

  it("never opens a real account, only registered test logins", async () => {
    expect(await effectiveUser(OWNER, signViewAs(OWNER, REALSUB))).toBeNull();
    expect(await effectiveUser(OWNER, signViewAs(OWNER, CREW))).toBeNull();
  });

  it("stops working when the owner is no longer the owner or the login is no longer a test login", async () => {
    const cookie = signViewAs(OWNER, TSUB);
    await pg.current.query("update public.profiles set role = 'crew' where id = $1", [OWNER]);
    expect(await effectiveUser(OWNER, cookie)).toBeNull();
    await pg.current.query("update public.profiles set role = 'owner' where id = $1", [OWNER]);
    await pg.current.query("update public.profiles set role = 'pending', sub_id = null where id = $1", [TSUB]);
    expect(await effectiveUser(OWNER, cookie)).toBeNull();
    await pg.current.query("update public.profiles set role = 'sub', sub_id = $2 where id = $1", [TSUB, SUBREC]);
    expect(await effectiveUser(OWNER, cookie)).toEqual({ id: TSUB, kind: "sub" });
    await pg.current.query("delete from public.test_logins where kind = 'sub'");
    expect(await effectiveUser(OWNER, cookie)).toBeNull();
    await pg.current.query(`insert into public.test_logins (kind, user_id, record_id, added_by) values ('sub', '${TSUB}', '${SUBREC}', '${OWNER}')`);
  });

  it("stops working if the test login is moved onto a real record or its emails change", async () => {
    const cookie = signViewAs(OWNER, TSUB);
    // Relinked to a real sub's record: refused, even though it's still a sub login.
    await pg.current.query("update public.profiles set sub_id = $2 where id = $1", [TSUB, REALREC]);
    expect(await effectiveUser(OWNER, cookie)).toBeNull();
    await pg.current.query("update public.profiles set sub_id = $2 where id = $1", [TSUB, SUBREC]);
    // The record's email changed to a real address: refused.
    await pg.current.query("update public.subs set email = 'someone@else.com' where id = $1", [SUBREC]);
    expect(await effectiveUser(OWNER, cookie)).toBeNull();
    await pg.current.query("update public.subs set email = 'boss+testsub@example.com' where id = $1", [SUBREC]);
    // The login's email changed: refused.
    await pg.current.query("update auth.users set email = 'someone@else.com' where id = $1", [TSUB]);
    expect(await effectiveUser(OWNER, cookie)).toBeNull();
    await pg.current.query("update auth.users set email = 'boss+testsub@example.com' where id = $1", [TSUB]);
    expect(await effectiveUser(OWNER, cookie)).toEqual({ id: TSUB, kind: "sub" });
  });

  it("refuses forged, edited, expired or borrowed cookies", async () => {
    const good = signViewAs(OWNER, TSUB);
    expect(readViewAs(good)).toEqual({ ownerId: OWNER, testUserId: TSUB });
    // Swap the test account for a real one: the signature no longer matches.
    expect(readViewAs(good.replace(TSUB, REALSUB))).toBeNull();
    expect(readViewAs(undefined)).toBeNull();
    expect(readViewAs("garbage")).toBeNull();
    // A sign-in cookie can't be passed off as a view-as cookie, or the reverse.
    expect(readViewAs(signSession(OWNER))).toBeNull();
    expect(readSession(good)).toBeNull();
    // Signed for another purpose: refused.
    expect(readFor("view-as", signFor("other", [OWNER, TSUB], 60), 2)).toBeNull();
    // Expired.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 13 * 60 * 60 * 1000);
    expect(readViewAs(good)).toBeNull();
    vi.useRealTimers();
  });
});

describe("which records can be test logins", () => {
  it("only the owner's own + addresses", () => {
    expect(isOwnerAlias("boss@example.com", "boss+testsub@example.com")).toBe(true);
    expect(isOwnerAlias("Boss@Example.com", "BOSS+testowner@example.com")).toBe(true);
    expect(isOwnerAlias("boss@example.com", "boss@example.com")).toBe(false);
    expect(isOwnerAlias("boss@example.com", "realsub@example.com")).toBe(false);
    expect(isOwnerAlias("boss@example.com", "boss+x@other.com")).toBe(false);
    expect(isOwnerAlias("boss@example.com", "notboss+x@example.com")).toBe(false);
    expect(isOwnerAlias("boss@example.com", null)).toBe(false);
  });
});

describe("setting up a test login", () => {
  const owner = { id: OWNER, email: "boss@example.com" };

  it("undoes everything when the new login doesn't link up, leaving no stray login", async () => {
    const rec = "00000000-0000-0000-0000-0000000000b1";
    await pg.current.query("insert into public.subs values ($1, 'boss+new@example.com')", [rec]);
    // This test database has no sign-up trigger, so the new login gets no profile: a mismatch.
    expect(await registerTestLogin(owner, "sub", rec)).toMatch(/set up as something else/);
    expect((await pg.current.query("select id from auth.users where email = 'boss+new@example.com'")).rows).toEqual([]);
  });

  it("refuses real addresses and an alias shared by a sub and a client", async () => {
    expect(await registerTestLogin(owner, "sub", REALREC)).toMatch(/own \+ email/);
    const rec = "00000000-0000-0000-0000-0000000000b2";
    await pg.current.query("insert into public.subs values ($1, 'boss+shared@example.com')", [rec]);
    await pg.current.query("insert into public.clients values ($1, 'boss+shared@example.com')", ["00000000-0000-0000-0000-0000000000b3"]);
    expect(await registerTestLogin(owner, "sub", rec)).toMatch(/More than one/);
  });

  it("registers a correctly linked test login", async () => {
    await pg.current.query("delete from public.test_logins where kind = 'sub'");
    expect(await registerTestLogin(owner, "sub", SUBREC)).toBeNull();
    expect((await pg.current.query("select user_id, record_id from public.test_logins where kind = 'sub'")).rows).toEqual([{ user_id: TSUB, record_id: SUBREC }]);
  });
});
