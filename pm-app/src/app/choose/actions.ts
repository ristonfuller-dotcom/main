"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isLocalMode } from "@/lib/supabase/server";
import { VIEW_AS_COOKIE, VIEW_AS_SECONDS, signViewAs, type TestKind } from "@/lib/local/view-as";
import { realOwner, registerTestLogin, registeredTestLogins } from "@/lib/test-logins";

const back = (error: string) => redirect("/choose?error=" + encodeURIComponent(error));

/** Open Job Manager as the owner's Test Sub or Test Owner, or as yourself ("jm"). */
export async function openAs(formData: FormData) {
  const to = String(formData.get("to") ?? "");
  const store = await cookies();
  if (to === "jm") {
    store.delete(VIEW_AS_COOKIE);
    redirect("/today");
  }
  if (!isLocalMode()) redirect("/");
  const owner = await realOwner();
  if (!owner) redirect("/");
  const login = (await registeredTestLogins()).find((t) => t.kind === to);
  if (!login) back("Set up that test login first.");
  store.set(VIEW_AS_COOKIE, signViewAs(owner.id, login!.user_id), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: VIEW_AS_SECONDS,
    secure: process.env.PM_ONLINE === "1",
  });
  redirect(to === "sub" ? "/sub" : "/portal");
}

/** "Back to Job Manager" from the test view. Only ever removes the test view. */
export async function backToJobManager() {
  (await cookies()).delete(VIEW_AS_COOKIE);
  redirect("/today");
}

/** Register a sub or client record (one of the owner's own + addresses) as a test login. */
export async function useAsTestLogin(formData: FormData) {
  if (!isLocalMode()) redirect("/");
  const owner = await realOwner();
  if (!owner) redirect("/");
  const kind = String(formData.get("kind") ?? "") as TestKind;
  const id = String(formData.get("id") ?? "");
  const problem = await registerTestLogin(owner, kind, id);
  if (problem) back(problem);
  redirect("/choose");
}
