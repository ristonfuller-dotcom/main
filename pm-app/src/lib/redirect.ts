import "server-only";
import { headers } from "next/headers";
import { NextResponse } from "next/server";

/**
 * Redirect to a path on the address the person is actually using. Behind
 * Railway, request.url / nextUrl.origin is the server's inner address
 * (https://localhost:8080), and Next.js turns a relative Location into that
 * too, which sent people to a dead page (e.g. after Sign out). So build the
 * address from the Host header Railway passes along. APP_URL is only a fallback,
 * so the old railway.app address keeps working on its own.
 */
export async function redirectTo(path: string, status = 303): Promise<NextResponse> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const local = !host || /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|$)/.test(host);
  const base =
    !local && host
      ? `${h.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https"}://${host}`
      : process.env.APP_URL || (host ? `http://${host}` : "http://localhost:3000");
  return NextResponse.redirect(new URL(path, base), status);
}
