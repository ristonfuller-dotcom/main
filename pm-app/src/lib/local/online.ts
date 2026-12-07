// The online version (PM_ONLINE=1, e.g. on Railway) runs on the same built-in
// database as the PC, kept on a disk that survives restarts. People sign in
// with their email and a password. A one-time link (emailed through Resend,
// or copied and texted by the owner) is how someone sets their first password
// or a new one. Nobody can sign in by just typing an email.
import "server-only";
import crypto from "crypto";
import { asAdmin } from "./db";

export const isOnline = () => process.env.PM_LOCAL === "1" && process.env.PM_ONLINE === "1";

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/** The app's public address, from APP_URL or the request. */
export function appUrl(fallbackOrigin: string): string {
  return (process.env.APP_URL || fallbackOrigin).replace(/\/+$/, "");
}

/**
 * Whether this email may get a sign-in link. Before anyone has signed in,
 * only OWNER_EMAIL can, so a stranger can't claim the owner login. After
 * that: people who already have a login, people the owner invited, subs
 * and clients on file, and
 * anyone listed in STAFF_EMAILS (e.g. a partner). Nobody else gets email.
 */
export async function mayGetLink(email: string): Promise<boolean> {
  const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const owner = list(process.env.OWNER_EMAIL);
  if (owner.includes(email)) return true;
  const { rows } = await asAdmin((db) =>
    db.query<{ owners: number; known: boolean }>(
      `select (select count(*)::int from public.profiles where role = 'owner') as owners,
              exists (select 1 from public.profiles where lower(email) = $1)
              or exists (select 1 from public.subs where lower(email) = $1)
              or exists (select 1 from public.clients where lower(email) = $1)
              or exists (select 1 from public.staff_invites where email = $1) as known`,
      [email],
    ),
  );
  if (Number(rows[0]?.owners ?? 0) === 0) return false;
  return !!rows[0]?.known || list(process.env.STAFF_EMAILS).includes(email);
}

export type LinkPurpose = "signin" | "password";

/**
 * A one-time link for this email, good for `hours`. A "signin" link signs
 * them in (and asks for a password first if they don't have one yet). A
 * "password" link always asks for a new password.
 */
export async function makeLoginLink(
  email: string,
  next: string,
  origin: string,
  hours = 1,
  purpose: LinkPurpose = "signin",
): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  await asAdmin((db) =>
    db.query(
      "insert into public.login_tokens (token_hash, email, next_path, expires_at, purpose) values ($1, $2, $3, now() + make_interval(hours => $4), $5)",
      [hash(token), email.trim().toLowerCase(), next, hours, purpose],
    ),
  );
  return `${appUrl(origin)}/auth/link?t=${token}`;
}

/** Use up a link. Returns the email and where to go, or null if it's bad, used or expired. */
export async function redeemLoginLink(token: string): Promise<{ email: string; next: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  const { rows } = await asAdmin((db) =>
    db.query<{ email: string; next_path: string | null }>(
      "update public.login_tokens set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning email, next_path",
      [hash(token)],
    ),
  );
  const r = rows[0];
  return r ? { email: r.email, next: r.next_path || "/" } : null;
}

/** Peek at a link without using it: who it's for and whether they must pick a password. */
export async function peekLink(token: string): Promise<{ email: string; needsPassword: boolean } | null> {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  const { rows } = await asAdmin((db) =>
    db.query<{ email: string; purpose: string; has_pw: boolean }>(
      `select t.email, t.purpose, exists (select 1 from public.login_passwords p where p.email = t.email) as has_pw
         from public.login_tokens t where t.token_hash = $1 and t.used_at is null and t.expires_at > now()`,
      [hash(token)],
    ),
  );
  const r = rows[0];
  return r ? { email: r.email, needsPassword: r.purpose === "password" || !r.has_pw } : null;
}

// ---- Passwords -------------------------------------------------------------

export const MIN_PASSWORD = 8;

/** A plain-words problem with this new password, or null if it's fine. */
export function passwordProblem(pw: string, again?: string): string | null {
  if (pw.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (pw.length > 200) return "That password is too long.";
  if (again !== undefined && pw !== again) return "The two passwords don't match.";
  return null;
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scrypt(pw: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((ok, fail) =>
    crypto.scrypt(pw, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? fail(e) : ok(key))),
  );
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function checkPasswordHash(pw: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, salt, key] = parts;
  const want = Buffer.from(key, "base64url");
  const got = await scrypt(pw, Buffer.from(salt, "base64url"), Number(N), Number(r), Number(p), want.length);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

export async function setPassword(email: string, pw: string): Promise<void> {
  const clean = email.trim().toLowerCase();
  const h = await hashPassword(pw);
  await asAdmin((db) =>
    db.query(
      `insert into public.login_passwords (email, password_hash) values ($1, $2)
       on conflict (email) do update set password_hash = excluded.password_hash, updated_at = now()`,
      [clean, h],
    ),
  );
  // Any password links still out there for this email stop working.
  await asAdmin((db) =>
    db.query("update public.login_tokens set used_at = now() where email = $1 and purpose = 'password' and used_at is null", [clean]),
  );
  // A new password signs this person out on every device (sign in again after).
  const { signOutEverywhere } = await import("./client");
  await signOutEverywhere({ email: clean });
}

export async function hasPassword(email: string): Promise<boolean> {
  const { rows } = await asAdmin((db) =>
    db.query("select 1 from public.login_passwords where email = $1", [email.trim().toLowerCase()]),
  );
  return rows.length > 0;
}

// Slow down password guessing. Wrong tries are counted per email AND per
// device (internet address): after 8 wrong tries, that email is locked for
// 15 minutes on that device only, so a stranger guessing at the owner's
// email locks out themselves, not the owner. A device that tries 30 wrong
// passwords across any emails is locked too, and an email that gets 100
// wrong tries from everywhere in 15 minutes is locked everywhere (a big,
// spread-out attack). Kept in memory (one server).
const FAILS = new Map<string, { n: number; until: number }>();
const LOCK_MS = 15 * 60 * 1000;
const LIMITS = { emailDevice: 8, device: 30, email: 100 };

export type PasswordCheck = "ok" | "wrong" | "no_password" | "locked";

function failKeys(email: string, ip: string) {
  return [
    { key: `ed:${email}|${ip}`, max: LIMITS.emailDevice },
    { key: `d:${ip}`, max: LIMITS.device },
    { key: `e:${email}`, max: LIMITS.email },
  ];
}

function isLocked(email: string, ip: string): boolean {
  const now = Date.now();
  return failKeys(email, ip).some(({ key, max }) => {
    const f = FAILS.get(key);
    return !!f && f.until > now && f.n >= max;
  });
}

function noteFail(email: string, ip: string) {
  const now = Date.now();
  for (const { key } of failKeys(email, ip)) {
    const f = FAILS.get(key);
    FAILS.set(key, { n: f && f.until > now ? f.n + 1 : 1, until: now + LOCK_MS });
  }
  // Keep the map small.
  if (FAILS.size > 5000) for (const [k, f] of FAILS) if (f.until <= now) FAILS.delete(k);
}

/**
 * Check an email + password from one device (`ip`). Wrong email and wrong
 * password look the same to the caller.
 */
export async function checkPassword(email: string, pw: string, ip = "unknown"): Promise<PasswordCheck> {
  const clean = email.trim().toLowerCase();
  if (isLocked(clean, ip)) return "locked";
  const { rows } = await asAdmin((db) =>
    db.query<{ password_hash: string }>("select password_hash from public.login_passwords where email = $1", [clean]),
  );
  const stored = rows[0]?.password_hash;
  if (stored && (await checkPasswordHash(pw, stored))) {
    FAILS.delete(`ed:${clean}|${ip}`);
    return "ok";
  }
  noteFail(clean, ip);
  return stored ? "wrong" : "no_password";
}

/** The visitor's internet address, as Railway passes it along. */
export async function clientIp(): Promise<string> {
  const { headers } = await import("next/headers");
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

/** Send an email through Resend. Throws with a plain message when it fails. */
export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  // For testing: write the email to the server log instead of sending it.
  if (process.env.PM_MAIL_TO_LOG === "1") {
    console.log(`[mail] to=${to} subject=${subject}\n${text}`);
    return;
  }
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("Email isn't set up yet (RESEND_API_KEY is missing).");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.MAIL_FROM || "Job Manager <onboarding@resend.dev>", to: [to], subject, text }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`The email didn't send (${res.status}). ${body.slice(0, 200)}`);
  }
}
