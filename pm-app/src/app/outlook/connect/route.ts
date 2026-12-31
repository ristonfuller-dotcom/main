import { randomBytes } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { authorizeUrl, outlookConfig } from "@/lib/outlook";
import { redirectTo } from "@/lib/redirect";

/** Sends an owner to Microsoft to allow reading their own mail. */
export async function GET() {
  const profile = await getProfile();
  if (profile?.role !== "owner" || !outlookConfig()) return await redirectTo("/settings?outlook=unavailable#outlook", 302);
  const state = randomBytes(16).toString("hex");
  (await cookies()).set("outlook_state", state, { httpOnly: true, sameSite: "lax", path: "/outlook", maxAge: 600, secure: process.env.PM_ONLINE === "1" });
  return NextResponse.redirect(authorizeUrl(state), 302);
}
