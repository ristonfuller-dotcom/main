import "server-only";
import { headers } from "next/headers";

/** This request's own address (https://host), for links in emails. APP_URL wins when set. */
export async function requestOrigin(): Promise<string | undefined> {
  if (process.env.APP_URL) return process.env.APP_URL;
  try {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host");
    return host ? `${h.get("x-forwarded-proto") ?? "https"}://${host}` : undefined;
  } catch {
    return undefined;
  }
}
