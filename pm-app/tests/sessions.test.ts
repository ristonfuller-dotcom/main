// Sign-in safety: cookies end when you sign out everywhere, and wrong
// passwords lock out the guesser's device, not the account owner.
import crypto from "crypto";
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.SESSION_SECRET = "test-secret-at-least-16-chars";

let session: typeof import("@/lib/local/session");
let online: typeof import("@/lib/local/online");
let client: typeof import("@/lib/local/client");
let db: typeof import("@/lib/local/db");

beforeAll(async () => {
  session = await import("@/lib/local/session");
  online = await import("@/lib/local/online");
  client = await import("@/lib/local/client");
  db = await import("@/lib/local/db");
  await db.asAdmin((d) => d.query("insert into auth.users (email) values ('owner@example.com')"));
});

const uid = "11111111-2222-3333-4444-555555555555";

describe("sign-in cookies", () => {
  it("round-trips the user and their sign-out-everywhere number", () => {
    expect(session.readSession(session.signSession(uid, 3))).toEqual({ uid, epoch: 3 });
  });
  it("still accepts cookies made before the number existed, as number 0", () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const body = `${uid}.${exp}`;
    const sig = crypto.createHmac("sha256", process.env.SESSION_SECRET!).update(body).digest("base64url");
    expect(session.readSession(`${body}.${sig}`)).toEqual({ uid, epoch: 0 });
  });
  it("rejects a cookie someone edited", () => {
    const c = session.signSession(uid, 0).split(".");
    c[1] = "5";
    expect(session.readSession(c.join("."))).toBeNull();
  });
});

describe("passwords", () => {
  it("locks the guessing device, not the owner's", async () => {
    await online.setPassword("owner@example.com", "right-password-1");
    for (let i = 0; i < 8; i++) expect(await online.checkPassword("owner@example.com", "wrong", "6.6.6.6")).toBe("wrong");
    expect(await online.checkPassword("owner@example.com", "right-password-1", "6.6.6.6")).toBe("locked");
    expect(await online.checkPassword("owner@example.com", "right-password-1", "10.0.0.1")).toBe("ok");
  });

  it("ends every sign-in when the password changes or on 'sign out everywhere'", async () => {
    const epoch = async () =>
      Number((await db.asAdmin((d) => d.query<{ epoch: number }>(
        "select coalesce((select epoch from public.session_epochs e join auth.users u on u.id = e.user_id where u.email = 'owner@example.com'), 0) as epoch",
      ))).rows[0].epoch);
    const before = await epoch();
    await online.setPassword("owner@example.com", "right-password-2");
    expect(await epoch()).toBe(before + 1);
    const [{ id }] = (await db.asAdmin((d) => d.query<{ id: string }>("select id from auth.users where email = 'owner@example.com'"))).rows;
    await client.signOutEverywhere({ id });
    expect(await epoch()).toBe(before + 2);
  });
});
