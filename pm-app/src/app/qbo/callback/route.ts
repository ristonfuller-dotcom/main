import { redirectTo } from "@/lib/redirect";
import { cookies } from "next/headers";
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
    return await redirectTo("/settings?qbo=failed", 307);
  }
  try {
    await saveConnection(await createClient(), code, realm);
  } catch (e) {
    return await redirectTo(`/settings?qbo=failed&why=${encodeURIComponent((e as Error).message)}`, 307);
  }
  return await redirectTo("/settings?qbo=connected", 307);
}
