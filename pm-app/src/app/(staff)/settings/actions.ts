"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireOwner, requireStaff } from "@/lib/auth";
import { num, percentAsFraction, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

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

/** Owner adds a partner or manager: name, email, Owner or Crew. Online it also makes a 7-day sign-in link to text them. */
export async function addPerson(fd: FormData) {
  await requireOwner();
  const email = (text(fd, "email") ?? "").toLowerCase();
  const name = text(fd, "full_name");
  const role = text(fd, "role");
  const back = (msg: string) => redirect(`/settings?error=${encodeURIComponent(msg)}#team`);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) back("Enter their email.");
  if (role !== "owner" && role !== "crew") back("Pick Owner or Crew.");
  if (process.env.PM_LOCAL !== "1") back("Adding people here works in the Job Manager copy on your PC or online.");

  const { asAdmin } = await import("@/lib/local/db");
  await asAdmin(async (db) => {
    const found = await db.query<{ id: string }>("select id from auth.users where lower(email) = $1", [email]);
    const id = found.rows[0]?.id ?? (await db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).rows[0].id;
    await db.query(
      "update public.profiles set role = $2::public.user_role, client_id = null, full_name = coalesce($3, full_name) where id = $1",
      [id, role, name],
    );
  });
  revalidatePath("/settings");
  await sendPersonLink(email);
}

/** A 7-day sign-in link for someone on the team, shown on Settings to copy and text. */
export async function makePersonLink(fd: FormData) {
  await requireOwner();
  await sendPersonLink((text(fd, "email") ?? "").toLowerCase());
}

async function sendPersonLink(email: string): Promise<never> {
  const { isOnline, makeLoginLink } = await import("@/lib/local/online");
  if (!isOnline()) redirect(`/settings?saved=1#team`);
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const link = await makeLoginLink(email, "/", origin, 24 * 7);
  redirect(`/settings?link=${encodeURIComponent(link)}&for=${encodeURIComponent(email)}#team`);
}
