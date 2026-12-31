// Signed sign-in cookie for the built-in database mode. The cookie holds the
// user id, an expiry and an HMAC, so it can't be made up or edited.
import "server-only";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { hasDatabase, localDataDir, secretAsidePath } from "./db";

const DAYS = 30;

let cached: string | null = null;
let saved = false;
/** SESSION_SECRET from the environment, or a random one kept next to the data. */
function secret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  const dir = localDataDir();
  const file = path.join(dir === "memory" ? process.cwd() : dir, "session-secret");
  if (!cached) {
    // While a new database is being made, the secret waits beside the folder.
    for (const f of dir === "memory" ? [file] : [file, secretAsidePath(dir)]) {
      try {
        cached = fs.readFileSync(f, "utf8").trim();
        saved = true;
        break;
      } catch {
        // try the next place
      }
    }
    cached ??= crypto.randomBytes(32).toString("hex");
  }
  // The database refuses to start in a folder that already has files in it, so the
  // secret is only written once the database has made its folder (PG_VERSION).
  if (!saved && (dir === "memory" || hasDatabase(dir))) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, cached, { mode: 0o600 });
    saved = true;
  }
  return cached;
}

const mac = (body: string) => crypto.createHmac("sha256", secret()).update(body).digest("base64url");

export const SESSION_MAX_AGE = 60 * 60 * 24 * DAYS;

/**
 * A cookie for this user. `epoch` is their "sign out on all devices" number when the
 * cookie was made: once that number goes up, this cookie stops working.
 */
export function signSession(uid: string, epoch = 0): string {
  const body = `${uid}.${epoch}.${Math.floor(Date.now() / 1000) + SESSION_MAX_AGE}`;
  return `${body}.${mac(body)}`;
}

/** The user id and number in a valid, unexpired cookie, or null. The caller checks the number is current. */
export function readSession(value: string | undefined): { uid: string; epoch: number } | null {
  if (!value) return null;
  const parts = value.split(".");
  const sig = parts.pop()!;
  // Cookies made before the number existed are just uid.exp and count as number 0.
  if (parts.length !== 2 && parts.length !== 3) return null;
  const [uid, epoch, exp] = parts.length === 2 ? [parts[0], "0", parts[1]] : parts;
  if (!/^[0-9a-f-]{36}$/i.test(uid) || !/^\d+$/.test(epoch) || !/^\d+$/.test(exp)) return null;
  const good = Buffer.from(mac(parts.join(".")));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return { uid, epoch: Number(epoch) };
}

/**
 * A signed value for one purpose only. The purpose is part of what's signed, so a sign-in
 * cookie can never be passed off as a "view as" cookie, or the other way round.
 */
export function signFor(purpose: string, fields: string[], seconds: number): string {
  const body = [...fields, String(Math.floor(Date.now() / 1000) + seconds)].join(".");
  return `${body}.${mac(`${purpose}:${body}`)}`;
}

/** The fields of a valid, unexpired value signed for this purpose, or null. */
export function readFor(purpose: string, value: string | undefined, count: number): string[] | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== count + 2) return null;
  const sig = parts.pop()!;
  const exp = parts[parts.length - 1];
  if (!/^\d+$/.test(exp)) return null;
  const good = Buffer.from(mac(`${purpose}:${parts.join(".")}`));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return parts.slice(0, count);
}
