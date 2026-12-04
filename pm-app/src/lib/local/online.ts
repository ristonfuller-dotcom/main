// The online version (PM_ONLINE=1, e.g. on Railway) runs on the same built-in
// database as the PC, kept on a disk that survives restarts. People sign in
// with a one-time link sent by email (Resend), or a link the owner copies and
// texts them. Nobody can sign in by just typing an email.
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

/** A one-time sign-in link for this email, good for `hours`. */
export async function makeLoginLink(email: string, next: string, origin: string, hours = 1): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  await asAdmin((db) =>
    db.query(
      "insert into public.login_tokens (token_hash, email, next_path, expires_at) values ($1, $2, $3, now() + make_interval(hours => $4))",
      [hash(token), email.trim().toLowerCase(), next, hours],
    ),
  );
  return `${appUrl(origin)}/auth/link?t=${token}`;
}

/** Use up a sign-in link. Returns the email and where to go, or null if it's bad, used or expired. */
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

/** Peek at a link without using it, for the "Sign in" button page. */
export async function linkIsGood(token: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return false;
  const { rows } = await asAdmin((db) =>
    db.query("select 1 from public.login_tokens where token_hash = $1 and used_at is null and expires_at > now()", [hash(token)]),
  );
  return rows.length > 0;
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
