import { cookies } from "next/headers";
import { getProfile } from "@/lib/auth";
import { OutlookError, saveOutlook } from "@/lib/outlook";
import { checkMailbox } from "@/lib/outlook-check";
import { redirectTo } from "@/lib/redirect";

/** Microsoft sends the owner back here with a one-time code. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const store = await cookies();
  const expected = store.get("outlook_state")?.value;
  store.delete({ name: "outlook_state", path: "/outlook" });
  const done = (note: string) => redirectTo(`/settings?outlook=${note}#outlook`, 302);
  const profile = await getProfile();
  if (profile?.role !== "owner" || !expected || url.searchParams.get("state") !== expected) return await done("failed");
  // AADSTS65001/90094/90095: this Microsoft 365 wants an admin to say yes first.
  const refused = url.searchParams.get("error");
  if (refused) return await done(/AADSTS(65001|9009\d)/.test(url.searchParams.get("error_description") ?? "") || refused === "consent_required" ? "admin" : "declined");
  const code = url.searchParams.get("code");
  if (!code) return await done("failed");
  try {
    await saveOutlook(profile.id, code);
  } catch (e) {
    if (e instanceof OutlookError) return await done(e.problem === "key" ? "key" : "failed");
    return await done(/more than reading/.test((e as Error).message) ? "too-much" : "admin");
  }
  // The first look can take a few minutes, so don't keep them waiting for it.
  void checkMailbox(profile.id);
  return await done("connected");
}
