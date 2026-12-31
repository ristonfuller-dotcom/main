// Intuit requires the QuickBooks sign-in to be stored encrypted. The key comes from the
// app's own client secret, which lives only in the hosting settings, so a copy of the
// database (or a backup file) can't be used to reach QuickBooks.
import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";

const PREFIX = "enc1:";
const keyFrom = (clientSecret: string) => Buffer.from(hkdfSync("sha256", clientSecret, "", "job-manager qbo sign-in", 32));

/** AES-256-GCM, a fresh random nonce each time. */
export function seal(plain: string, clientSecret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(clientSecret), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

/** The saved value back, or null when it can't be opened: changed, or locked with a different client secret. */
export function unseal(saved: string, clientSecret: string): string | null {
  if (!saved.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(saved.slice(PREFIX.length), "base64");
    const d = createDecipheriv("aes-256-gcm", keyFrom(clientSecret), raw.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
