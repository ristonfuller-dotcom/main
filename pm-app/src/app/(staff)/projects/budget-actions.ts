"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { bool, num, text } from "@/lib/form";
import { todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { TYPE_LABEL, isCostType } from "@/lib/cost-groups";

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
  const type = text(fd, "cost_type");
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
    // Blank = the category's type.
    cost_type: isCostType(type) ? type : null,
  });
  back(projectId, error?.message, "Cost added.");
}

export async function deleteCost(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("cost_entries").delete().eq("id", text(fd, "id") ?? "").neq("source", "quickbooks").neq("source", "sub_invoice");
  back(projectId, error?.message);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Move the ticked cost rows to a cost type, or back to their category's type
 * ("default"). Nothing is deleted: Not job cost rows stay on the job, left out
 * of its totals. Only rows of this job move, and the message says how many.
 * Doing it twice gives the same result.
 */
export async function setCostType(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const choice = text(fd, "cost_type");
  const ids = [...new Set(fd.getAll("ids").map(String).filter((s) => UUID.test(s)))];
  const filter = text(fd, "filter");
  const showAll = text(fd, "all");
  const go = (q: Record<string, string>): never => {
    revalidatePath(`/projects/${projectId}`);
    revalidatePath(`/projects/${projectId}/budget`);
    const params = new URLSearchParams({ ...(filter ? { type: filter } : {}), ...(showAll ? { all: "1" } : {}), ...q });
    redirect(`/projects/${projectId}/budget?${params}#${text(fd, "anchor") ?? "costs"}`);
  };
  if (choice !== "default" && !isCostType(choice)) go({ error: "Pick a cost type to move them to." });
  if (!ids.length) go({ error: "Tick the costs to move first." });
  const supabase = await createClient();
  let moved = 0;
  let dollars = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("cost_entries")
      .update({ cost_type: choice === "default" ? null : choice })
      .eq("project_id", projectId)
      .in("id", ids.slice(i, i + 200))
      .select("id, amount");
    if (error) go({ error: moved ? `Moved ${moved}, then: ${error.message}` : error.message });
    moved += (data ?? []).length;
    dollars += (data ?? []).reduce((s, r) => s + Number(r.amount), 0);
  }
  if (!moved) go({ error: "None of those costs are on this job any more. Reload and try again." });
  const where = choice === "default" ? "back to their category's type" : `to ${TYPE_LABEL[choice as keyof typeof TYPE_LABEL]}`;
  const amount = dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });
  go({ ok: `Moved ${moved} cost${moved === 1 ? "" : "s"} (${amount}) ${where}.${moved < ids.length ? ` ${ids.length - moved} were not on this job.` : ""}` });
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
