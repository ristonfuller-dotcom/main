"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { bool, num, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

function itemFields(fd: FormData) {
  return {
    name: text(fd, "name") ?? "Item",
    description: text(fd, "description"),
    cost_code_id: text(fd, "cost_code_id"),
    cost_type_id: text(fd, "cost_type_id"),
    unit: text(fd, "unit") ?? "ea",
    unit_cost: Math.max(0, num(fd, "unit_cost")),
    markup_pct: num(fd, "markup_pct"),
    taxable: bool(fd, "taxable"),
    active: fd.has("active_present") ? bool(fd, "active") : true,
  };
}

function back(error?: string): never {
  revalidatePath("/catalog");
  redirect(error ? `/catalog?error=${encodeURIComponent(error)}` : "/catalog");
}

export async function saveItem(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const id = text(fd, "id");
  const { error } = id
    ? await supabase.from("catalog_items").update(itemFields(fd)).eq("id", id)
    : await supabase.from("catalog_items").insert(itemFields(fd));
  back(error?.message);
}

export async function deleteItem(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("catalog_items").delete().eq("id", text(fd, "id") ?? "");
  back(error?.message);
}

export async function saveCostCode(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const id = text(fd, "id");
  const row = { code: text(fd, "code") ?? "", name: text(fd, "name") ?? "", sort: num(fd, "sort") };
  if (!row.code || !row.name) back("A cost code needs a number and a name.");
  const { error } = id
    ? await supabase.from("cost_codes").update(row).eq("id", id)
    : await supabase.from("cost_codes").insert(row);
  back(error?.message.includes("cost_codes_code_key") ? "That cost code number is already used." : error?.message);
}

export async function deleteCostCode(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("cost_codes").delete().eq("id", text(fd, "id") ?? "");
  back(error?.message);
}

export async function saveCostType(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const id = text(fd, "id");
  const row = { name: text(fd, "name") ?? "", sort: num(fd, "sort") };
  if (!row.name) back("A cost type needs a name.");
  const { error } = id
    ? await supabase.from("cost_types").update(row).eq("id", id)
    : await supabase.from("cost_types").insert(row);
  back(error?.message.includes("cost_types_name_key") ? "That cost type already exists." : error?.message);
}

export async function deleteCostType(fd: FormData) {
  await requireStaff();
  const supabase = await createClient();
  const { error } = await supabase.from("cost_types").delete().eq("id", text(fd, "id") ?? "");
  back(error?.message);
}
