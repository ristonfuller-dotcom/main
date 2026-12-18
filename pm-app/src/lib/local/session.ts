// Signed sign-in cookie for the built-in database mode. The cookie holds the
// user id, an expiry and an HMAC, so it can't be made up or edited.
import "server-only";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { localDataDir } from "./db";

const DAYS = 30;

let cached: string | null = null;
/** SESSION_SECRET from the environment, or a random one kept next to the data. */
function secret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  if (cached) return cached;
  const dir = localDataDir();
  const file = path.join(dir === "memory" ? process.cwd() : dir, "session-secret");
  try {
    cached = fs.readFileSync(file, "utf8").trim();
  } catch {
    cached = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cached, { mode: 0o600 });
  }
  return cached;
}

const mac = (body: string) => crypto.createHmac("sha256", secret()).update(body).digest("base64url");

export const SESSION_MAX_AGE = 60 * 60 * 24 * DAYS;

/**
 * A cookie for this user. `epoch` is the user's sign-out-everywhere number
 * when the cookie was made: once it goes up, this cookie stops working.
 */
export function signSession(uid: string, epoch = 0): string {
  const body = `${uid}.${epoch}.${Math.floor(Date.now() / 1000) + SESSION_MAX_AGE}`;
  return `${body}.${mac(body)}`;
}

/** The user id and epoch in a valid, unexpired cookie, or null. */
export function readSession(value: string | undefined): { uid: string; epoch: number } | null {
  if (!value) return null;
  const parts = value.split(".");
  // Cookies made before epochs existed (uid.exp.sig) count as epoch 0.
  if (parts.length === 3) parts.splice(1, 0, "");
  if (parts.length !== 4) return null;
  const [uid, ep, exp, sig] = parts;
  if (!/^[0-9a-f-]{36}$/i.test(uid) || !/^\d*$/.test(ep) || !/^\d+$/.test(exp)) return null;
  const good = Buffer.from(mac(ep === "" ? `${uid}.${exp}` : `${uid}.${ep}.${exp}`));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return { uid, epoch: Number(ep || 0) };
}
