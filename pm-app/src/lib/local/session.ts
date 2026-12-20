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

export function signSession(uid: string): string {
  const body = `${uid}.${Math.floor(Date.now() / 1000) + SESSION_MAX_AGE}`;
  return `${body}.${mac(body)}`;
}

/** The user id in a valid, unexpired cookie, or null. */
export function readSession(value: string | undefined): string | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [uid, exp, sig] = parts;
  if (!/^[0-9a-f-]{36}$/i.test(uid) || !/^\d+$/.test(exp)) return null;
  const good = Buffer.from(mac(`${uid}.${exp}`));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return uid;
}

/** Signs any short text (no dots allowed inside parts) with an expiry, like the sign-in cookie. */
export function signText(parts: string[], maxAgeSeconds: number): string {
  const body = `${parts.join("~")}.${Math.floor(Date.now() / 1000) + maxAgeSeconds}`;
  return `${body}.${mac(body)}`;
}

/** The parts of a valid, unexpired value made by signText, or null. */
export function readText(value: string | undefined): string[] | null {
  if (!value) return null;
  const pieces = value.split(".");
  if (pieces.length !== 3) return null;
  const [body, exp, sig] = pieces;
  if (!/^\d+$/.test(exp)) return null;
  const good = Buffer.from(mac(`${body}.${exp}`));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return body.split("~");
}
