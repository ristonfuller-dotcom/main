"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireClient } from "@/lib/auth";
import { bool, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

export async function clientSign(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const name = text(fd, "signer_name");
  const back = (msg: string): never => redirect(`/portal/estimates/${id}?error=${encodeURIComponent(msg)}`);
  if (!name) back("Type your full name to sign.");
  if (!bool(fd, "agree")) back("Tick the box to agree to the proposal and terms.");

  const h = await headers();
  const supabase = await createClient();
  const { error } = await supabase.rpc("sign_estimate", {
    p_estimate_id: id,
    p_signer_name: name,
    p_selected_optional: fd.getAll("opt").map(String),
    p_ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip"),
    p_user_agent: h.get("user-agent"),
  });
  if (error) back(error.message);
  revalidatePath("/portal");
  redirect(`/portal/estimates/${id}?signed=1`);
}

export async function clientDecline(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("decline_estimate", { p_estimate_id: id, p_reason: text(fd, "reason") });
  if (error) redirect(`/portal/estimates/${id}?error=${encodeURIComponent(error.message)}`);
  revalidatePath("/portal");
  redirect(`/portal/estimates/${id}`);
}

export async function clientApproveChangeOrder(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const back = (q: string): never => redirect(`/portal/change-orders/${id}?${q}`);
  const name = text(fd, "signer_name");
  if (!name) back(`error=${encodeURIComponent("Type your full name to approve.")}`);
  if (!bool(fd, "agree")) back(`error=${encodeURIComponent("Tick the box to agree to the change.")}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("approve_change_order", { p_id: id, p_name: name });
  if (error) back(`error=${encodeURIComponent(error.message)}`);
  revalidatePath("/portal");
  back("approved=1");
}

export async function clientDeclineChangeOrder(fd: FormData) {
  await requireClient();
  const id = text(fd, "id");
  if (!id) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("decline_change_order", { p_id: id, p_reason: text(fd, "reason") ?? "" });
  revalidatePath("/portal");
  redirect(`/portal/change-orders/${id}${error ? `?error=${encodeURIComponent(error.message)}` : ""}`);
}

export async function clientChooseSelection(fd: FormData) {
  await requireClient();
  const projectId = text(fd, "project_id");
  if (!projectId) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("choose_selection", {
    p_selection_id: text(fd, "selection_id"),
    p_option_id: text(fd, "option_id"),
    p_notes: text(fd, "notes") ?? "",
  });
  revalidatePath(`/portal/selections/${projectId}`);
  redirect(`/portal/selections/${projectId}${error ? `?error=${encodeURIComponent(error.message)}` : "?saved=1"}`);
}
