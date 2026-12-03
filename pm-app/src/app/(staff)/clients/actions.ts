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
