// Shared bits for the connector's web addresses and replies.
import "server-only";
import { NextResponse } from "next/server";
import { SCOPES } from "./oauth";

/**
 * The address people actually use (https://jobs.example.com). Behind Railway,
 * request.url is the server's inner address, so read the Host header Railway
 * passes along, the same way lib/redirect.ts does. APP_URL is the fallback.
 */
export function publicOrigin(req: Request): string {
  const h = req.headers;
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim();
  const local = !host || /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|$)/.test(host);
  if (!local && /^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) {
    const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() === "http" ? "http" : "https";
    return `${proto}://${host}`;
  }
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  return host ? `http://${host}` : "http://localhost:3000";
}

export const mcpUrl = (req: Request) => `${publicOrigin(req)}/mcp`;
export const resourceMetadataUrl = (req: Request) => `${publicOrigin(req)}/.well-known/oauth-protected-resource`;

const noStore = { "Cache-Control": "no-store" };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
}

/** The 401 that tells Claude where to sign in (RFC 9728). */
export function unauthorized(req: Request, error = "invalid_token"): NextResponse {
  return json({ error, error_description: "Sign in to Job Manager to connect." }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(req)}", scope="${SCOPES.join(" ")}"${error === "invalid_token" ? ', error="invalid_token"' : ""}`,
  });
}

/** The connector only runs on the built-in database (what runs online). */
export const connectorAvailable = () => process.env.PM_LOCAL === "1";

export function bearer(req: Request): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1] : null;
}
