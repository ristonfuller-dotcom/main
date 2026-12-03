import { randomBytes } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { authorizeUrl, qboConfig } from "@/lib/qbo";

/** Sends the owner to Intuit to approve the link. */
export async function GET(req: Request) {
  const profile = await getProfile();
  if (profile?.role !== "owner" || !qboConfig()) return NextResponse.redirect(new URL("/settings?qbo=unavailable", req.url));
  const state = randomBytes(16).toString("hex");
  (await cookies()).set("qbo_state", state, { httpOnly: true, sameSite: "lax", path: "/qbo", maxAge: 600 });
  return NextResponse.redirect(authorizeUrl(state));
}
