"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient, isLocalMode } from "@/lib/supabase/server";
import { safePath } from "@/lib/form";
import { isLoopbackHost } from "@/lib/local/hosting";

const safeNext = (next: FormDataEntryValue | null) => safePath(next);

export async function sendLoginLink(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const next = safeNext(formData.get("next"));
  if (!email) redirect("/login?error=" + encodeURIComponent("Enter your email."));

  const h = await headers();
  const origin = h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;

  if (isLocalMode()) {
    const online = await import("@/lib/local/online");
    // Online, people sign in with a password. A link only goes out to set one.
    if (online.isOnline()) redirect("/login?forgot=1&email=" + encodeURIComponent(email));
    // No-password sign-in is for this computer only. Reached any other way (another
    // device, a tunnel or proxy to the internet), refuse it.
    const fwd = h.get("x-forwarded-host");
    if (!isLoopbackHost(h.get("host")) || (fwd && !fwd.split(",").every((x) => isLoopbackHost(x)))) {
      redirect("/login?error=" + encodeURIComponent("Sign-in without a password only works on the computer running Job Manager."));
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

const back = (q: Record<string, string>) => "/login?" + new URLSearchParams(q).toString();

/** Online: sign in with email and password. */
export async function signInWithPassword(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const next = safeNext(formData.get("next"));
  const online = await import("@/lib/local/online");
  if (!isLocalMode() || !online.isOnline()) redirect("/login");
  if (!email || !password) redirect(back({ error: "Enter your email and password.", email, next }));
  const result = await online.checkPassword(email, password, await online.clientIp());
  if (result === "locked") {
    redirect(back({ error: "Too many wrong tries. Wait 15 minutes, or use \"First time here or forgot your password?\" to set a new one.", email, next }));
  }
  if (result === "no_password") {
    redirect(
      back({
        forgot: "1",
        email,
        next,
        error: "You haven't picked a password yet. Press the button below and we'll email you a link to set one.",
      }),
    );
  }
  if (result !== "ok") redirect(back({ error: "That email and password don't match.", email, next }));
  const { localSignIn } = await import("@/lib/local/client");
  await localSignIn(email, "password");
  // The owner with test logins set up picks how to open Job Manager.
  const { chooserAfterSignIn } = await import("@/lib/test-logins");
  redirect((await chooserAfterSignIn(email, next)) ? "/choose" : next);
}

/** Online: email a link to set (or reset) your password. */
export async function sendPasswordLink(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const next = safeNext(formData.get("next"));
  const online = await import("@/lib/local/online");
  if (!isLocalMode() || !online.isOnline()) redirect("/login");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) redirect(back({ forgot: "1", email, error: "That email doesn't look right." }));
  if (!(await online.mayGetLink(email))) {
    redirect(
      back({ forgot: "1", email, error: "That email isn't set up in Job Manager. Ask the owner to add you, then try again." }),
    );
  }
  const h = await headers();
  const origin = h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  try {
    const link = await online.makeLoginLink(email, next, origin, 1, "password");
    await online.sendEmail(
      email,
      "Set your Job Manager password",
      `Open this link to set your Job Manager password:\n\n${link}\n\nIt works once and expires in 1 hour. After that, sign in with your email and the new password.\n\nIf you didn't ask for this, ignore this email. Your password hasn't changed.`,
    );
  } catch (e) {
    redirect(back({ forgot: "1", email, error: (e as Error).message }));
  }
  redirect(back({ sent: email }));
}
