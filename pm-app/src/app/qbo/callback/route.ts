import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { saveConnection } from "@/lib/qbo";
import { createClient } from "@/lib/supabase/server";

/** Intuit sends the owner back here with a one-time code. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const store = await cookies();
  const expected = store.get("qbo_state")?.value;
  store.delete("qbo_state");
  const profile = await getProfile();
  const code = url.searchParams.get("code");
  const realm = url.searchParams.get("realmId");
  if (profile?.role !== "owner" || !expected || url.searchParams.get("state") !== expected || !code || !realm) {
    return NextResponse.redirect(new URL("/settings?qbo=failed", req.url));
  }
  try {
    await saveConnection(await createClient(), code, realm);
  } catch (e) {
    return NextResponse.redirect(new URL(`/settings?qbo=failed&why=${encodeURIComponent((e as Error).message)}`, req.url));
  }
  return NextResponse.redirect(new URL("/settings?qbo=connected", req.url));
}
