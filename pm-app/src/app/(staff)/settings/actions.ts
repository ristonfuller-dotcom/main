"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner, requireStaff } from "@/lib/auth";
import { num, percentAsFraction, text } from "@/lib/form";
import { createClient, isLocalMode } from "@/lib/supabase/server";
import { publicUrl } from "@/lib/notify";

export async function saveCompany(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { error } = await supabase
    .from("company_settings")
    .update({
      name: text(fd, "name") ?? "Your Company",
      phone: text(fd, "phone"),
      email: text(fd, "email"),
      address: text(fd, "address"),
      license_no: text(fd, "license_no"),
      default_markup_pct: num(fd, "default_markup_pct", 20),
      default_tax_rate: percentAsFraction(fd, "default_tax_pct"),
      default_terms: text(fd, "default_terms") ?? "",
      payment_instructions: text(fd, "payment_instructions") ?? "",
      require_waiver: fd.get("require_waiver") === "on",
      require_paperwork: fd.get("require_paperwork") === "on",
      retainage_enabled: fd.get("retainage_enabled") === "on",
      client_features: fd.get("client_features") === "on",
      ...(fd.has("owner_contract_terms") ? { owner_contract_terms: text(fd, "owner_contract_terms") ?? "" } : {}),
    })
    .eq("id", true);
  revalidatePath("/settings");
  redirect(error ? `/settings?error=${encodeURIComponent(error.message)}` : "/settings?saved=1");
}

export async function saveMyName(fd: FormData) {
  const me = await requireStaff();
  const supabase = await createClient();
  await supabase.from("profiles").update({ full_name: text(fd, "full_name") }).eq("id", me.id);
  revalidatePath("/settings");
  redirect("/settings?saved=1");
}

export async function setRole(fd: FormData) {
  await requireOwner();
  const id = text(fd, "id");
  const role = text(fd, "role");
  if (!id || !role || !["owner", "crew", "pending", "sub"].includes(role)) return;
  const supabase = await createClient();
  // A sub or client login can't be turned into staff from the Team list by mistake.
  const { data: current } = await supabase.from("profiles").select("role").eq("id", id).maybeSingle();
  if (current && (current.role === "sub" || current.role === "client") && role !== current.role) {
    redirect(`/settings?error=${encodeURIComponent("That's a sub or client login. Change it on the Subs page instead.")}#team`);
  }
  const { data: changed, error } = await supabase.from("profiles").update({ role, client_id: null }).eq("id", id).select("email");
  // "No access" also ends their sign-ins, so an old phone doesn't come back to life if they're let in again later.
  if (!error && role === "pending" && isLocalMode() && changed?.[0]) {
    const { signOutEverywhere } = await import("@/lib/local/db");
    await signOutEverywhere(changed[0].email as string);
  }
  revalidatePath("/settings");
  redirect(error ? `/settings?error=${encodeURIComponent(error.message)}` : "/settings?saved=1");
}

const WAIVER_TEXTS = ["waiver_conditional_text", "waiver_unconditional_text", "waiver_final_conditional_text", "waiver_final_unconditional_text"];

/** Subs: automatic emails, signed contracts, and the pay checklist. */
export async function saveSubRules(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { error } = await supabase
    .from("company_settings")
    .update({
      email_subs: fd.get("email_subs") === "on",
      reminder_emails: fd.get("reminder_emails") === "on",
      require_signed_contract: fd.get("require_signed_contract") === "on",
      require_pay_waivers: fd.get("require_pay_waivers") === "on",
      subcontract_terms: text(fd, "subcontract_terms") ?? "",
      supplier_waiver_min: Math.max(0, num(fd, "supplier_waiver_min", 5000)),
      // A wording left blank stays as it was: a waiver can't be empty.
      ...Object.fromEntries(WAIVER_TEXTS.map((k) => [k, text(fd, k)]).filter(([, v]) => v)),
    })
    .eq("id", true);
  revalidatePath("/settings");
  redirect(error ? `/settings?error=${encodeURIComponent(error.message)}` : "/settings?saved=1#subs");
}

export type InviteState = { ok?: string; error?: string; link?: string; email?: string } | null;

/**
 * Invite a partner or crew member. Their role is set now, so when they sign
 * in the first time they're straight in. Online, they get an email with a
 * sign-in link (good for 7 days); the owner also gets the link to copy and
 * text, in case the email doesn't arrive.
 */
export async function inviteUser(_prev: InviteState, fd: FormData): Promise<InviteState> {
  const me = await requireOwner();
  const email = (text(fd, "email") ?? "").toLowerCase();
  const role = text(fd, "role") === "owner" ? "owner" : "crew";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "That email doesn't look right." };

  const supabase = await createClient();
  const { error } = await supabase
    .from("staff_invites")
    .upsert({ email, role, invited_by: me.id, invited_at: new Date().toISOString(), accepted_at: null }, { onConflict: "email" });
  if (error) return { error: error.message };

  // Already signed in once (waiting as "No access")? Give them the role now.
  const { data: existing } = await supabase.from("profiles").select("id, role").eq("email", email).maybeSingle();
  if (existing && existing.id !== me.id && ["pending", "crew", "owner"].includes(existing.role as string)) {
    await supabase.from("profiles").update({ role, client_id: null }).eq("id", existing.id);
    await supabase.from("staff_invites").update({ accepted_at: new Date().toISOString() }).eq("email", email);
  }
  revalidatePath("/settings");

  const roleName = role === "owner" ? "Owner" : "Crew";
  if (process.env.PM_LOCAL !== "1" || process.env.PM_ONLINE !== "1") {
    return {
      ok: `${email} is invited as ${roleName}. They sign in on the sign-in page with that email.`,
      email,
    };
  }

  const { makeLoginLink, sendEmail } = await import("@/lib/local/online");
  const { requestOrigin } = await import("@/lib/origin");
  const base = publicUrl(await requestOrigin());
  const link = await makeLoginLink(email, "/", base, 24 * 7);
  const { data: company } = await supabase.from("company_settings").select("name").single();
  const named = (company?.name as string | undefined)?.trim();
  const from = named && named !== "Your Company" ? `${named}'s Job Manager` : "Job Manager";
  const subject = `You're invited to ${from}`;
  const body =
    `${me.full_name ?? me.email} added you to ${from} as ${roleName}.\n\n` +
    `Open this link to pick your password and sign in (good for 7 days, works once):\n${link}\n\n` +
    `After that, sign in any time at ${base}/login with this email and your password.\n`;
  let status: "sent" | "failed" = "sent";
  let detail: string | null = null;
  try {
    await sendEmail(email, subject, body);
  } catch (e) {
    status = "failed";
    detail = (e as Error).message;
  }
  const { asAdmin } = await import("@/lib/local/db");
  await asAdmin((db) =>
    db.query(
      "insert into public.email_log (kind, to_email, subject, body, status, detail) values ('staff_invite', $1, $2, $3, $4, $5)",
      [email, subject, body.replace(link, "(sign-in link)"), status, detail],
    ),
  ).catch(() => {});

  return status === "sent"
    ? { ok: `Invite emailed to ${email} as ${roleName}. You can also copy the link below and text it to them.`, link, email }
    : {
        error: `${email} is invited as ${roleName}, but the email didn't go out. Copy the link below and text it to them. (${detail})`,
        link,
        email,
      };
}

export async function cancelInvite(fd: FormData) {
  await requireOwner();
  const email = text(fd, "email");
  if (!email) return;
  const supabase = await createClient();
  await supabase.from("staff_invites").delete().eq("email", email.toLowerCase());
  revalidatePath("/settings");
  redirect("/settings?saved=1#team");
}

const isOnlineMode = () => process.env.PM_LOCAL === "1" && process.env.PM_ONLINE === "1";

/** Change your own password (online only). */
export async function changeMyPassword(fd: FormData) {
  const me = await requireStaff();
  const back = (q: string) => redirect(`/settings?${q}#password`);
  if (!isOnlineMode()) back("error=" + encodeURIComponent("Passwords are only used in the online version."));
  const online = await import("@/lib/local/online");
  const current = String(fd.get("current") ?? "");
  const pw = String(fd.get("password") ?? "");
  const problem = online.passwordProblem(pw, String(fd.get("again") ?? ""));
  if (problem) back("error=" + encodeURIComponent(problem));
  if (await online.hasPassword(me.email)) {
    const ok = await online.checkPassword(me.email, current, await online.clientIp());
    if (ok === "locked") back("error=" + encodeURIComponent("Too many wrong tries. Wait 15 minutes."));
    if (ok !== "ok") back("error=" + encodeURIComponent("Your current password isn't right."));
  }
  // The new password signs you out everywhere; stay signed in on this one.
  await online.setPassword(me.email, pw);
  const { setSignInCookie } = await import("@/lib/local/client");
  await setSignInCookie(me.id);
  back("saved=1");
}

/** "Sign out on all devices": ends every sign-in you have, this one too (online only). */
export async function signOutAllDevices() {
  const me = await requireStaff();
  if (!isOnlineMode()) redirect("/settings");
  const { signOutEverywhere } = await import("@/lib/local/db");
  await signOutEverywhere(me.email);
  await (await createClient()).auth.signOut();
  redirect("/login?signedout=1");
}

export type PasswordLinkState = { ok?: string; error?: string; link?: string; email?: string } | null;

/**
 * Owner: give someone a link to set a new password (they forgot it, or never
 * picked one). It's emailed to them and shown here to copy and text.
 */
export async function makePasswordLink(_prev: PasswordLinkState, fd: FormData): Promise<PasswordLinkState> {
  await requireOwner();
  if (!isOnlineMode()) return { error: "Passwords are only used in the online version." };
  const id = text(fd, "id");
  const supabase = await createClient();
  const { data: person } = await supabase.from("profiles").select("email").eq("id", id ?? "").maybeSingle();
  const email = (person?.email as string | undefined)?.trim().toLowerCase();
  if (!email) return { error: "Couldn't find that person." };

  const { makeLoginLink, sendEmail } = await import("@/lib/local/online");
  const { requestOrigin } = await import("@/lib/origin");
  const base = publicUrl(await requestOrigin());
  const link = await makeLoginLink(email, "/", base, 24 * 7, "password");
  const subject = "Set your Job Manager password";
  const body =
    `Open this link to pick a new Job Manager password (good for 7 days, works once):\n${link}\n\n` +
    `After that, sign in at ${base}/login with this email and your new password.\n`;
  try {
    await sendEmail(email, subject, body);
    return { ok: `Emailed ${email} a link to set a new password. You can also copy it and text it.`, link, email };
  } catch (e) {
    return { error: `The email didn't go out. Copy the link and text it to them. (${(e as Error).message})`, link, email };
  }
}

/**
 * Settings > Jarvis greeting: upload the opening music (kind greeting_audio) or the
 * good night recording (kind greeting_night). The morning line is always live, never a recording. Replaces any earlier file of that kind.
 */
export async function uploadGreetingAudio(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { attachGreetingAudio, isGreetingKind } = await import("@/lib/files");
  const kind = fd.get("kind");
  let err: string | null = null;
  try {
    if (!isGreetingKind(kind)) throw new Error("Pick which greeting file this is.");
    const old = await greetingDocs(supabase, kind);
    await attachGreetingAudio(supabase, fd, kind);
    try {
      await deleteGreetingDocs(supabase, old);
    } catch (e) {
      throw new Error(`Your new file is saved, but the old one couldn't be deleted (${(e as Error).message}). Press Remove, then upload again.`);
    }
  } catch (e) {
    err = e instanceof Error ? e.message : "Could not save that file.";
  }
  revalidatePath("/", "layout");
  redirect(err ? `/settings?error=${encodeURIComponent(err)}#greeting` : "/settings?saved=1#greeting");
}

/** Settings > Jarvis greeting: remove the opening music (back to the built-in sound) or the good night recording. */
export async function removeGreetingAudio(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { isGreetingKind } = await import("@/lib/files");
  const kind = fd.get("kind");
  let err: string | null = null;
  try {
    if (!isGreetingKind(kind)) throw new Error("Pick which greeting file to remove.");
    await deleteGreetingDocs(supabase, await greetingDocs(supabase, kind));
  } catch (e) {
    err = e instanceof Error ? e.message : "Could not remove that file.";
  }
  revalidatePath("/", "layout");
  redirect(err ? `/settings?error=${encodeURIComponent(err)}#greeting` : "/settings?saved=1#greeting");
}

type DB = Awaited<ReturnType<typeof createClient>>;
type GreetingDoc = { id: string; storage_path: string };

async function greetingDocs(supabase: DB, kind: string): Promise<GreetingDoc[]> {
  const { data, error } = await supabase.from("documents").select("id, storage_path").eq("doc_kind", kind);
  if (error) throw new Error(error.message);
  return (data ?? []) as GreetingDoc[];
}

/**
 * Deletes old greeting files: the stored files first, then the document rows. If a file won't
 * delete, its row stays, so pressing Remove again can finish the job (nothing is left behind unseen).
 */
async function deleteGreetingDocs(supabase: DB, docs: GreetingDoc[]) {
  if (!docs.length) return;
  const { removeStoredFiles } = await import("@/lib/files");
  await removeStoredFiles(supabase, docs.map((d) => d.storage_path));
  const { error } = await supabase.from("documents").delete().in("id", docs.map((d) => d.id));
  if (error) throw new Error(error.message);
}

/** Settings > Jarvis: morning briefing on/off and where the weather comes from. */
export async function saveJarvis(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const lat = Number(fd.get("weather_lat"));
  const lon = Number(fd.get("weather_lon"));
  const okPlace = Number.isFinite(lat) && Number.isFinite(lon) && lat >= 15 && lat <= 72 && lon >= -180 && lon <= -60;
  const { error } = await supabase
    .from("company_settings")
    .update({
      briefing_on: fd.get("briefing_on") === "on",
      ...(okPlace ? { weather_place: text(fd, "weather_place") ?? "Wasilla", weather_lat: lat, weather_lon: lon } : {}),
    })
    .eq("id", true);
  revalidatePath("/", "layout");
  const err = error?.message ?? (okPlace ? null : "The weather location needs a US latitude and longitude, like 61.5814 and -149.4394.");
  redirect(err ? `/settings?error=${encodeURIComponent(err)}#jarvis` : "/settings?saved=1#jarvis");
}
