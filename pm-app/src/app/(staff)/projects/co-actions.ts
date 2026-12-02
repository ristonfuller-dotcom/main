"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

const go = (projectId: string, coId?: string, error?: string): never => {
  const path = `/projects/${projectId}/change-orders${coId ? `/${coId}` : ""}`;
  revalidatePath(path);
  revalidatePath(`/projects/${projectId}`);
  redirect(`${path}${error ? `?error=${encodeURIComponent(error)}` : ""}`);
};

function fields(fd: FormData) {
  return {
    title: text(fd, "title"),
    description: text(fd, "description"),
    budget_line_id: text(fd, "budget_line_id"),
    new_category: text(fd, "new_category"),
    cost_change: num(fd, "cost_change"),
    price_change: num(fd, "price_change"),
    subcontract_id: text(fd, "subcontract_id"),
    sub_change: num(fd, "sub_change"),
    days_change: Math.round(num(fd, "days_change")),
  };
}

export async function saveChangeOrder(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id");
  const f = fields(fd);
  if (!f.title) go(projectId, id ?? undefined, "Give the change order a title.");
  const supabase = await createClient();
  if (id) {
    const { error } = await supabase.from("change_orders").update(f).eq("id", id);
    go(projectId, id, error?.message);
  }
  const { data, error } = await supabase.from("change_orders").insert({ ...f, project_id: projectId }).select("id").single();
  if (error || !data) go(projectId, undefined, error?.message ?? "Could not save.");
  go(projectId, (data as { id: string }).id);
}

export async function sendChangeOrder(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { error } = await supabase
    .from("change_orders")
    .update({ status: "sent", sent_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "draft");
  go(projectId, id, error?.message);
}

export async function approveChangeOrderInHouse(fd: FormData) {
  const me = await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id")!;
  const supabase = await createClient();
  const { error } = await supabase.rpc("approve_change_order", {
    p_id: id,
    p_name: `${me.full_name || me.email} (approved in house)`,
  });
  go(projectId, id, error?.message);
}

export async function setChangeOrderStatus(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id")!;
  const to = text(fd, "to");
  const supabase = await createClient();
  if (to === "declined") {
    const { error } = await supabase.rpc("decline_change_order", { p_id: id, p_reason: text(fd, "reason") ?? "" });
    go(projectId, id, error?.message);
  }
  if (to !== "draft" && to !== "void") go(projectId, id, "Unknown status.");
  const { error } = await supabase.from("change_orders").update({ status: to }).eq("id", id).neq("status", "approved");
  go(projectId, id, error?.message);
}

export async function deleteChangeOrder(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("change_orders").delete().eq("id", text(fd, "id")!).eq("status", "draft");
  go(projectId, undefined, error?.message);
}
