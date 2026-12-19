"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

function clientFields(fd: FormData) {
  return {
    name: text(fd, "name") ?? "Unnamed client",
    email: text(fd, "email")?.toLowerCase() ?? null,
    phone: text(fd, "phone"),
    address: text(fd, "address"),
    notes: text(fd, "notes"),
  };
}

function friendly(message: string) {
  return message.includes("clients_email_key") ? "Another client already uses that email." : message;
}

export async function createClientRecord(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { data, error } = await supabase.from("clients").insert(clientFields(fd)).select("id").single();
  if (error) redirect("/clients?error=" + encodeURIComponent(friendly(error.message)));
  revalidatePath("/clients");
  redirect(`/clients/${data.id}`);
}

export async function updateClientRecord(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.from("clients").update(clientFields(fd)).eq("id", id);
  if (error) redirect(`/clients/${id}?error=${encodeURIComponent(friendly(error.message))}`);
  revalidatePath(`/clients/${id}`);
  redirect(`/clients/${id}?saved=1`);
}

export async function addContact(fd: FormData) {
  await requireStaff();
  const clientId = text(fd, "client_id");
  if (!clientId) return;
  const supabase = await createClient();
  const { error } = await supabase.from("contacts").insert({
    client_id: clientId,
    name: text(fd, "name") ?? "Contact",
    title: text(fd, "title"),
    email: text(fd, "email"),
    phone: text(fd, "phone"),
  });
  if (error) redirect(`/clients/${clientId}?error=${encodeURIComponent(error.message)}`);
  revalidatePath(`/clients/${clientId}`);
}

export async function deleteContact(fd: FormData) {
  await requireStaff();
  const id = text(fd, "id");
  const clientId = text(fd, "client_id");
  if (!id) return;
  const supabase = await createClient();
  await supabase.from("contacts").delete().eq("id", id);
  revalidatePath(`/clients/${clientId}`);
}

export type OwnerInviteState = { ok?: string; error?: string; link?: string } | null;

/**
 * Invite a building owner to their owner portal. They sign in with the email
 * on their client record. Online, they get an email with a link to pick a
 * password (good for 7 days); staff also get the link to copy and text.
 */
export async function inviteOwner(_prev: OwnerInviteState, fd: FormData): Promise<OwnerInviteState> {
  const me = await requireStaff();
  const clientId = text(fd, "client_id");
  if (!clientId) return { error: "Missing client." };
  const supabase = await createClient();
  const { data: c } = await supabase.from("clients").select("name, email").eq("id", clientId).maybeSingle();
  const email = ((c?.email as string | null) ?? "").trim().toLowerCase();
  if (!email) return { error: "Add their email first (Details, below) and save." };

  // Signed in before the email was on file (waiting as "No access")? Link them now.
  const { data: existing } = await supabase.from("profiles").select("id, role").eq("email", email).maybeSingle();
  if (existing && existing.role === "pending") {
    await supabase.from("profiles").update({ role: "client", client_id: clientId }).eq("id", existing.id);
  } else if (existing && existing.role !== "client") {
    return { error: `${email} already signs in as staff or a sub, so it can't also be an owner login. Use another email for this owner.` };
  }

  if (process.env.PM_LOCAL !== "1" || process.env.PM_ONLINE !== "1") {
    return { ok: `${c!.name} can sign in on the sign-in page with ${email} once the app is online.` };
  }
  const { makeLoginLink, sendEmail } = await import("@/lib/local/online");
  const { requestOrigin } = await import("@/lib/origin");
  const { publicUrl } = await import("@/lib/notify");
  const base = publicUrl(await requestOrigin());
  const link = await makeLoginLink(email, "/portal", base, 24 * 7);
  const { data: company } = await supabase.from("company_settings").select("name").single();
  const from = (company?.name as string | undefined) && company!.name !== "Your Company" ? (company!.name as string) : "Your builder";
  const subject = `Your owner portal with ${from}`;
  const body =
    `Hi ${c!.name},\n\n${me.full_name ?? from} set up your owner portal for your project. In it you can read and sign your contract, ` +
    `approve change orders, see invoices, the schedule and photos.\n\n` +
    `Open this link to pick your password and sign in (good for 7 days, works once):\n${link}\n\n` +
    `After that, sign in any time at ${base}/login with this email and your password.\n\nThanks,\n${from}`;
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
      "insert into public.email_log (kind, to_email, subject, body, status, detail) values ('owner_invite', $1, $2, $3, $4, $5)",
      [email, subject, body.replace(link, "(sign-in link)"), status, detail],
    ),
  ).catch(() => {});
  return status === "sent"
    ? { ok: `Invite emailed to ${email}. You can also copy the link below and text it to them.`, link }
    : { error: `The email didn't go out (${detail}). Copy the link below and text it to them.`, link };
}
