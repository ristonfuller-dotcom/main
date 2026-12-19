"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { bool, num, text } from "@/lib/form";
import { todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

function back(projectId: string, error?: string | null, ok?: string): never {
  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/projects/${projectId}/budget`);
  redirect(
    `/projects/${projectId}/budget${error ? `?error=${encodeURIComponent(error)}` : ok ? `?ok=${encodeURIComponent(ok)}` : ""}`,
  );
}

export async function saveBudgetLine(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const id = text(fd, "id");
  const name = text(fd, "name");
  if (!name) back(projectId, "A budget line needs a name.");
  const supabase = await createClient();
  const fields = {
    name,
    category: name,
    budgeted_cost: num(fd, "budgeted_cost"),
    committed_cost: num(fd, "committed_cost"),
    // Only the Edit form carries the "finished" box; other forms leave it alone.
    ...(text(fd, "has_finished") ? { finished: bool(fd, "finished") } : {}),
  };
  const { error } = id
    ? await supabase.from("budget_lines").update(fields).eq("id", id)
    : await supabase
        .from("budget_lines")
        .insert({ ...fields, project_id: projectId, price: fields.budgeted_cost, source: "manual", sort: num(fd, "sort", 999) });
  back(projectId, error?.message, "Budget line saved.");
}

export async function deleteBudgetLine(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("budget_lines").delete().eq("id", text(fd, "id") ?? "");
  back(projectId, error?.message);
}

export async function addCost(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const amount = num(fd, "amount");
  if (!amount) back(projectId, "Enter an amount.");
  const supabase = await createClient();
  const lineId = text(fd, "budget_line_id");
  let category: string | null = null;
  if (lineId) {
    const { data } = await supabase.from("budget_lines").select("name, category").eq("id", lineId).maybeSingle();
    category = (data?.category ?? data?.name) as string | null;
  }
  if (!category) category = text(fd, "category");
  const { error } = await supabase.from("cost_entries").insert({
    project_id: projectId,
    budget_line_id: lineId,
    category,
    // Undated costs drop out of date-based reviews: default to today (Alaska).
    entry_date: text(fd, "entry_date") ?? todayLocal(),
    vendor: text(fd, "vendor"),
    invoice_no: text(fd, "invoice_no"),
    description: text(fd, "description"),
    amount,
    source: "manual",
  });
  back(projectId, error?.message, "Cost added.");
}

export async function deleteCost(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("cost_entries").delete().eq("id", text(fd, "id") ?? "");
  back(projectId, error?.message);
}

/** File every cost from this vendor under a category, now and in future imports. */
export async function setVendorCategory(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const vendor = text(fd, "vendor");
  const category = text(fd, "category");
  if (!vendor || !category) back(projectId, "Pick a category.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("vendor_categories")
    .upsert({ vendor: vendor.toLowerCase(), category, updated_at: new Date().toISOString() }, { onConflict: "vendor" });
  if (error) back(projectId, error.message);
  const { error: e2 } = await supabase
    .from("cost_entries")
    .update({ category, budget_line_id: null })
    .eq("vendor", vendor)
    .eq("category", "Uncategorized");
  back(projectId, e2?.message, `Set ${vendor} to ${category}.`);
}
