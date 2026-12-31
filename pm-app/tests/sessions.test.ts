// Sign-in safety: "Sign out on all devices" ends old sign-ins, nobody signed in before it
// existed is kicked out, and wrong passwords lock out the guesser, not the owner.
import crypto from "crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));

process.env.PM_LOCAL = "1";
process.env.PM_ONLINE = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.SESSION_SECRET = "test-secret-at-least-16-chars";

import { LOCAL_COOKIE, createLocalClient, localSignIn, setSignInCookie, signedInUserId, viewingAs } from "@/lib/local/client";
import { asAdmin, signOutEverywhere } from "@/lib/local/db";
import { checkPassword, linkTarget, makeLoginLink, peekLink, redeemLoginLink, setPassword } from "@/lib/local/online";
import { readSession, signSession } from "@/lib/local/session";
import { VIEW_AS_COOKIE, signViewAs } from "@/lib/local/view-as";
import { registerTestLogin } from "@/lib/test-logins";

const EMAIL = "boss@example.com";
let owner = "";

/** A cookie exactly as the app made them before "sign out on all devices" existed. */
function oldCookie(uid: string) {
  const body = `${uid}.${Math.floor(Date.now() / 1000) + 600}`;
  return `${body}.${crypto.createHmac("sha256", process.env.SESSION_SECRET!).update(body).digest("base64url")}`;
}
const signedInAs = async () => (await (await createLocalClient()).auth.getUser()).data.user?.id ?? null;

beforeAll(async () => {
  await localSignIn(EMAIL);
  owner = (await signedInAs())!;
  expect(owner).toBeTruthy();
});
beforeEach(async () => {
  jar.clear();
  await asAdmin((db) => db.query("delete from public.session_epochs"));
});

describe("sign out on all devices", () => {
  it("keeps everyone signed in who was signed in before this existed", async () => {
    jar.set(LOCAL_COOKIE, oldCookie(owner));
    expect(await signedInAs()).toBe(owner);
  });

  it("ends old and new cookies, and signing in again works", async () => {
    await localSignIn(EMAIL);
    const cookies = [oldCookie(owner), jar.get(LOCAL_COOKIE)!];
    await signOutEverywhere(EMAIL);
    for (const c of cookies) {
      jar.set(LOCAL_COOKIE, c);
      expect(await signedInAs()).toBeNull();
      expect(await signedInUserId()).toBeNull();
    }
    await localSignIn(EMAIL);
    expect(await signedInAs()).toBe(owner);
  });

  it("only touches that person", async () => {
    await localSignIn("crew@example.com");
    await signOutEverywhere(EMAIL);
    expect(await signedInAs()).toBeTruthy();
  });

  it("refuses an edited number", () => {
    const c = signSession(owner, 0).split(".");
    c[1] = "5";
    expect(readSession(c.join("."))).toBeNull();
    expect(readSession(signSession(owner, 3))).toEqual({ uid: owner, epoch: 3 });
  });

  it("a new password ends the other devices but not the one it was changed on", async () => {
    const phone = oldCookie(owner);
    await setPassword(EMAIL, "new-password-1");
    await setSignInCookie(owner);
    expect(await signedInAs()).toBe(owner);
    jar.set(LOCAL_COOKIE, phone);
    expect(await signedInAs()).toBeNull();
  });

  it("Test logins keep working, and end with the owner's sign-in", async () => {
    const sub = await asAdmin((db) => db.query<{ id: string }>("insert into public.subs (name, email) values ('Test Sub', 'boss+testsub@example.com') returning id"));
    expect(await registerTestLogin({ id: owner, email: EMAIL }, "sub", sub.rows[0].id)).toBeNull();
    const test = await asAdmin((db) => db.query<{ user_id: string }>("select user_id from public.test_logins where kind = 'sub'"));
    const testId = test.rows[0].user_id;
    jar.set(LOCAL_COOKIE, oldCookie(owner));
    jar.set(VIEW_AS_COOKIE, signViewAs(owner, testId));
    expect(await signedInAs()).toBe(testId);
    expect(await signedInUserId()).toBe(owner);
    await signOutEverywhere(EMAIL);
    expect(await viewingAs()).toBeNull();
    expect(await signedInAs()).toBeNull();
  });
});

describe("wrong passwords", () => {
  const tries = async (n: number, email: string, ip: (i: number) => string | null) => {
    for (let i = 0; i < n; i++) await checkPassword(email, "wrong", ip(i));
  };
  beforeEach(() => setPassword(EMAIL, "right-password-1"));

  it("lock the guesser, not the owner", async () => {
    await tries(8, EMAIL, () => "6.6.6.6");
    expect(await checkPassword(EMAIL, "right-password-1", "6.6.6.6")).toBe("locked");
    expect(await checkPassword(EMAIL, "right-password-1", "10.0.0.1")).toBe("ok");
  });

  it("lock an address that tries many emails", async () => {
    for (let i = 0; i < 30; i++) await checkPassword(`someone${i}@example.com`, "wrong", "7.7.7.8");
    expect(await checkPassword(EMAIL, "right-password-1", "7.7.7.8")).toBe("locked");
  });

  it("don't lock everyone out when the address is unknown", async () => {
    for (let i = 0; i < 40; i++) await checkPassword(`other${i}@example.com`, "wrong", null);
    expect(await checkPassword(EMAIL, "right-password-1", null)).toBe("ok");
  });

  it("a spread-out attack locks the email until a new password is set", async () => {
    await tries(100, EMAIL, (i) => `9.0.0.${i}`);
    expect(await checkPassword(EMAIL, "right-password-1", "10.0.0.1")).toBe("locked");
    await setPassword(EMAIL, "right-password-2");
    expect(await checkPassword(EMAIL, "right-password-2", "10.0.0.1")).toBe("ok");
  });
});

describe("an emailed link opened again", () => {
  it("still says where it was headed, but never signs anyone in twice", async () => {
    const link = await makeLoginLink("Sub@Example.com", "/sub/scopes/1", "http://localhost:3000");
    const token = new URL(link).searchParams.get("t")!;
    expect(await redeemLoginLink(token)).toEqual({ email: "sub@example.com", next: "/sub/scopes/1" });
    expect(await redeemLoginLink(token)).toBeNull();
    expect(await peekLink(token)).toBeNull();
    expect(await linkTarget(token)).toEqual({ email: "sub@example.com", next: "/sub/scopes/1" });
    expect(await linkTarget("not-a-real-token-at-all-000")).toBeNull();
  });
});
