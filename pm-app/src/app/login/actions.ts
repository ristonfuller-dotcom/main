"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient, isLocalMode } from "@/lib/supabase/server";

function safeNext(next: FormDataEntryValue | null): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export async function sendLoginLink(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const next = safeNext(formData.get("next"));
  if (!email) redirect("/login?error=" + encodeURIComponent("Enter your email."));

  const h = await headers();
  const origin = h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;

  if (isLocalMode()) {
    const online = await import("@/lib/local/online");
    if (online.isOnline()) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) redirect("/login?error=" + encodeURIComponent("That email doesn't look right."));
      if (!(await online.mayGetLink(email))) {
        redirect(
          "/login?error=" +
            encodeURIComponent("That email isn't set up in Job Manager. Ask the owner to add you, then try again."),
        );
      }
      try {
        const link = await online.makeLoginLink(email, next, origin);
        await online.sendEmail(
          email,
          "Your Job Manager sign-in link",
          `Open this link to sign in to Job Manager:\n\n${link}\n\nIt works once and expires in 1 hour. If you didn't ask for it, ignore this email.`,
        );
      } catch (e) {
        redirect("/login?error=" + encodeURIComponent((e as Error).message));
      }
      redirect("/login?sent=" + encodeURIComponent(email));
    }
    const { localSignIn } = await import("@/lib/local/client");
    await localSignIn(email);
    redirect(next);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(next)}` },
  });
  if (error) redirect("/login?error=" + encodeURIComponent(error.message));
  redirect("/login?sent=" + encodeURIComponent(email));
}
