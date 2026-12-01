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

  if (isLocalMode()) {
    const { localSignIn } = await import("@/lib/local/client");
    await localSignIn(email);
    redirect(next);
  }

  const h = await headers();
  const origin = h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(next)}` },
  });
  if (error) redirect("/login?error=" + encodeURIComponent(error.message));
  redirect("/login?sent=" + encodeURIComponent(email));
}
