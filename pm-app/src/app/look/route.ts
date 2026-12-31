import type { NextRequest } from "next/server";
import { redirectTo } from "@/lib/redirect";
import { LOOK_COOKIE, LOOKS } from "@/lib/look";

/** Settings > Look: switch this device to another look, then reload Settings in it. Kept a year in a cookie. */
export async function POST(request: NextRequest) {
  const fd = await request.formData();
  const id = String(fd.get("look") ?? "");
  // Not request.url: behind Railway that is the server's inner address (see lib/redirect.ts).
  const res = await redirectTo("/settings#look");
  if (id && LOOKS.some((l) => l.id === id)) {
    res.cookies.set(LOOK_COOKIE, id, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: true, secure: process.env.PM_ONLINE === "1" });
  } else {
    res.cookies.delete(LOOK_COOKIE);
  }
  return res;
}
