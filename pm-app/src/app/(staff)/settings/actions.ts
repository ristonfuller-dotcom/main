"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner, requireStaff } from "@/lib/auth";
import { num, percentAsFraction, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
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
  const { error } = await supabase.from("profiles").update({ role, client_id: null }).eq("id", id);
  revalidatePath("/settings");
  redirect(error ? `/settings?error=${encodeURIComponent(error.message)}` : "/settings?saved=1");
}

/** Subs: automatic emails, signed contracts, and the pay checklist. */
export async function saveSubRules(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { error } = await supabase
    .from("company_settings")
    .update({
      email_subs: fd.get("email_subs") === "on",
      require_signed_contract: fd.get("require_signed_contract") === "on",
      require_pay_waivers: fd.get("require_pay_waivers") === "on",
      subcontract_terms: text(fd, "subcontract_terms") ?? "",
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
  const from = (company?.name as string | undefined) || "Job Manager";
  const subject = `You're invited to ${from}'s Job Manager`;
  const body =
    `${me.full_name ?? me.email} added you to ${from}'s Job Manager as ${roleName}.\n\n` +
    `Open this link to sign in (good for 7 days, works once):\n${link}\n\n` +
    `After that, sign in any time at ${base}/login with this email. We'll email you a fresh link each time.\n`;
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
