// "Look at their portal": the owner can open the sub portal or the owner
// (client) portal as a given sub or client without making a test login.
// A signed cookie names the owner and who they are looking as. Every database
// call during the look runs as a stand-in login that is rolled back (asPreview),
// and the middleware refuses all form posts, so nothing is saved or sent.
import "server-only";
import crypto from "crypto";
import { asAdmin, type PreviewLogin } from "./db";
import { readText, signText } from "./session";

export const PREVIEW_COOKIE = "pm_view_as";
export const PREVIEW_MAX_AGE = 4 * 60 * 60; // 4 hours

export type PreviewKind = "sub" | "client";
const UUID = /^[0-9a-f-]{36}$/i;

export function signPreview(ownerId: string, kind: PreviewKind, targetId: string): string {
  return signText([ownerId, kind, targetId], PREVIEW_MAX_AGE);
}

export function readPreview(value: string | undefined): { ownerId: string; kind: PreviewKind; targetId: string } | null {
  const parts = readText(value);
  if (!parts || parts.length !== 3) return null;
  const [ownerId, kind, targetId] = parts;
  if (!UUID.test(ownerId) || !UUID.test(targetId) || (kind !== "sub" && kind !== "client")) return null;
  return { ownerId, kind, targetId };
}

/** Same id every time for the same sub or client, and never a real login's id. */
function previewId(kind: PreviewKind, targetId: string): string {
  const h = crypto.createHash("sha256").update(`job-manager-preview:${kind}:${targetId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The stand-in login for a valid cookie, or null. Only honoured when the
 * person really signed in is the owner named in the cookie.
 */
export async function previewLogin(realUid: string, value: string | undefined): Promise<PreviewLogin | null> {
  const p = readPreview(value);
  if (!p || p.ownerId !== realUid) return null;
  return asAdmin(async (db) => {
    const owner = await db.query<{ role: string }>("select role::text as role from public.profiles where id = $1", [realUid]);
    if (owner.rows[0]?.role !== "owner") return null;
    const table = p.kind === "sub" ? "subs" : "clients";
    const row = await db.query<{ name: string; email: string | null }>(`select name, email from public.${table} where id = $1`, [p.targetId]);
    const t = row.rows[0];
    if (!t) return null;
    return {
      id: previewId(p.kind, p.targetId),
      email: t.email?.trim() || "(no email on file)",
      name: t.name,
      role: p.kind,
      subId: p.kind === "sub" ? p.targetId : null,
      clientId: p.kind === "client" ? p.targetId : null,
    };
  });
}
