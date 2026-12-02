"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { bool, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { readFirstSheet } from "@/lib/importers/xlsx";
import {
  UNCATEGORIZED,
  financingCategory, guessCategory,
  isConstructionAccount,
  isJobCostSummary,
  isPayeeLedger,
  parseJobCostSummary,
  parsePayeeLedger,
} from "@/lib/importers/yardi";

function fail(msg: string): never {
  redirect(`/import?error=${encodeURIComponent(msg)}`);
}

async function rowsFrom(fd: FormData) {
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) fail("Choose a spreadsheet file first.");
  if (!/\.xlsx$/i.test(file.name)) fail("Save the report as an Excel .xlsx file and try again.");
  try {
    return await readFirstSheet(await file.arrayBuffer());
  } catch {
    fail("That file couldn't be read as an Excel spreadsheet.");
  }
}

export async function importJobCost(fd: FormData) {
  await requireStaff();
  const rows = await rowsFrom(fd);
  if (!isJobCostSummary(rows)) fail("That file isn't a Yardi Job Cost Summary. Use the payee ledger import for ledgers.");
  let report;
  try {
    report = parseJobCostSummary(rows);
  } catch (e) {
    fail((e as Error).message);
  }
  const supabase = await createClient();
  const done: string[] = [];

  for (const job of report.jobs) {
    let { data: project } = await supabase.from("projects").select("id").eq("name", job.name).maybeSingle();
    if (!project) {
      const made = await supabase
        .from("projects")
        .insert({ name: job.name, status: "active", pricing_basis: "budget" })
        .select("id")
        .single();
      if (made.error) fail(made.error.message);
      project = made.data;
    }
    const projectId = project!.id as string;

    const { data: existing } = await supabase
      .from("budget_lines")
      .select("id, name, category")
      .eq("project_id", projectId);
    const lineByName = new Map(
      (existing ?? []).map((l) => [String(l.category ?? l.name).trim().toLowerCase(), l.id as string]),
    );

    const lineIds: (string | null)[] = [];
    for (const [i, l] of job.lines.entries()) {
      const k = l.category.trim().toLowerCase();
      const fields = { budgeted_cost: l.budget, committed_cost: l.revisedContract };
      const id = lineByName.get(k);
      if (id) {
        const { error } = await supabase.from("budget_lines").update(fields).eq("id", id);
        if (error) fail(error.message);
        lineIds.push(id);
      } else {
        const { data, error } = await supabase
          .from("budget_lines")
          .insert({ project_id: projectId, name: l.category, category: l.category, price: l.budget, sort: i, source: "import", ...fields })
          .select("id")
          .single();
        if (error) fail(error.message);
        lineByName.set(k, data.id);
        lineIds.push(data.id);
      }
    }

    // Billed-to-date is a snapshot: replace the last import's numbers.
    await supabase.from("cost_entries").delete().eq("project_id", projectId).eq("source", "yardi_job_cost");
    const entries = job.lines
      .map((l, i) => ({ l, id: lineIds[i] }))
      .filter(({ l }) => l.billedToDate !== 0)
      .map(({ l, id }) => ({
        project_id: projectId,
        budget_line_id: id,
        category: l.category,
        entry_date: report.periodEnd,
        description: `Billed to date per Yardi job cost report${report.period ? ` (${report.period})` : ""}`,
        amount: l.billedToDate,
        source: "yardi_job_cost",
      }));
    if (entries.length) {
      const { error } = await supabase.from("cost_entries").insert(entries);
      if (error) fail(error.message);
    }
    done.push(projectId);
    revalidatePath(`/projects/${projectId}`);
  }
  revalidatePath("/projects");
  redirect(`/import?jobs=${done.join(",")}`);
}

export async function importLedger(fd: FormData) {
  await requireStaff();
  const rows = await rowsFrom(fd);
  if (!isPayeeLedger(rows)) fail("That file isn't a Yardi Payee Ledger. Use the job cost import for job cost reports.");
  let ledger;
  try {
    ledger = parsePayeeLedger(rows);
  } catch (e) {
    fail((e as Error).message);
  }
  const supabase = await createClient();

  let projectId = text(fd, "project_id");
  if (!projectId) {
    const name = text(fd, "new_project_name") ?? ledger.property ?? "Imported job";
    const { data, error } = await supabase
      .from("projects")
      .insert({ name, status: "done", use_for_pricing: true, pricing_basis: "actual" })
      .select("id")
      .single();
    if (error) fail(error.message);
    projectId = data.id as string;
  }

  const onlyConstruction = bool(fd, "only_construction");
  const withFinancing = bool(fd, "include_financing");
  const picked = ledger.entries.filter(
    (e) => !onlyConstruction || isConstructionAccount(e.account) || (withFinancing && financingCategory(e) !== null),
  );
  if (!picked.length) fail("No construction cost rows found. Untick 'construction accounts only' to import everything.");

  const { data: known } = await supabase.from("vendor_categories").select("vendor, category");
  const knownMap = new Map((known ?? []).map((k) => [String(k.vendor).toLowerCase(), String(k.category)]));

  await supabase.from("cost_entries").delete().eq("project_id", projectId).eq("source", "yardi_payee_ledger");
  const batch = crypto.randomUUID();
  const toInsert = picked.map((e) => ({
    project_id: projectId,
    entry_date: e.date,
    vendor: e.vendor,
    invoice_no: e.invoiceNo || null,
    description: e.description || null,
    account: e.account || null,
    category:
      (isConstructionAccount(e.account) ? null : financingCategory(e)) ??
      guessCategory(e.vendor, e.description, knownMap) ??
      UNCATEGORIZED,
    amount: e.amount,
    source: "yardi_payee_ledger",
    import_batch: batch,
  }));
  for (let i = 0; i < toInsert.length; i += 200) {
    const { error } = await supabase.from("cost_entries").insert(toInsert.slice(i, i + 200));
    if (error) fail(error.message);
  }
  revalidatePath(`/projects/${projectId}`);
  redirect(`/projects/${projectId}/budget?imported=${toInsert.length}`);
}
