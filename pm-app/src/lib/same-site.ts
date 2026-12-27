import type { NextRequest } from "next/server";

/** Only Job Manager's own pages may call a route that spends money or changes things (no other site can ask in your name). */
export function sameSite(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin";
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}
