import { randomBytes } from "crypto";
import { cookies } from "next/headers";
import { redirectTo } from "@/lib/redirect";
import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { authorizeUrl, qboConfig } from "@/lib/qbo";

/** Sends the owner to Intuit to approve the link. */
export async function GET() {
  const profile = await getProfile();
  if (profile?.role !== "owner" || !qboConfig()) return await redirectTo("/settings?qbo=unavailable", 302);
  const state = randomBytes(16).toString("hex");
  (await cookies()).set("qbo_state", state, { httpOnly: true, sameSite: "lax", path: "/qbo", maxAge: 600, secure: process.env.PM_ONLINE === "1" });
  return NextResponse.redirect(authorizeUrl(state), 302);
}
