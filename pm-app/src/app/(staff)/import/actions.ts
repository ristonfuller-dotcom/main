"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { bool, text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { carryCostTypes, ledgerKey, snapshotKey } from "@/lib/cost-type-carry";
import { readFirstSheet } from "@/lib/importers/xlsx";
import {
  findDuplicates,
  isJobCostSummary,
  jobCostAccount,
  ledgerCategory,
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

type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * Every cost row one import source left on a job, page by page (an API read
 * may return fewer rows than asked for), so a re-import can keep the cost
 * types picked on them. Stops only when a page brings nothing new.
 */
async function everyRow(supabase: Client, cols: string, projectId: string, source: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let after: string | null = null;
  for (;;) {
    let q = supabase.from("cost_entries").select(cols).eq("project_id", projectId).eq("source", source);
    if (after) q = q.gte("id", after);
    const { data, error } = await q.order("id").limit(1000);
    if (error) fail(error.message);
    const page = ((data ?? []) as unknown as Record<string, unknown>[]).filter((r) => r.id !== after);
    out.push(...page);
    if (!page.length) return out;
    after = page[page.length - 1].id as string;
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

    // Billed-to-date is a snapshot: replace the last import's numbers, keeping
    // any cost type someone picked on a category's row.
    const typed = await everyRow(supabase, "id, category, cost_type", projectId, "yardi_job_cost");
    const { error: clearErr } = await supabase.from("cost_entries").delete().eq("project_id", projectId).eq("source", "yardi_job_cost");
    if (clearErr) fail(clearErr.message);
    const fresh = job.lines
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
    const entries = carryCostTypes(typed, fresh, snapshotKey).rows;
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

  const jobCostOnly = bool(fd, "job_cost_only");
  const picked = ledger.entries.filter((e) => !jobCostOnly || jobCostAccount(e) !== null);
  if (!picked.length) fail("No job cost rows found. Untick 'job cost only' to import everything.");
  const dups = findDuplicates(picked);
  const kept = picked.filter((_, i) => !dups.has(i));

  const { data: known } = await supabase.from("vendor_categories").select("vendor, category");
  const knownMap = new Map((known ?? []).map((k) => [String(k.vendor).toLowerCase(), String(k.category)]));

  // A re-import replaces the last one, so fixing the rules and importing again is
  // safe. Bills someone moved to another cost type keep it (src/lib/cost-type-carry.ts).
  // Every old row, typed or not, so bills that can't be told apart are caught.
  const typed = await everyRow(supabase, "id, entry_date, vendor, invoice_no, amount, account, description, cost_type", projectId, "yardi_payee_ledger");
  const { error: clearError } = await supabase
    .from("cost_entries")
    .delete()
    .eq("project_id", projectId)
    .eq("source", "yardi_payee_ledger");
  if (clearError) fail(clearError.message);
  const batch = crypto.randomUUID();
  const parsed = kept.map((e) => ({
    project_id: projectId,
    entry_date: e.date,
    vendor: e.vendor,
    invoice_no: e.invoiceNo || null,
    description: e.description || null,
    account: e.account || null,
    category: ledgerCategory(e, knownMap),
    amount: e.amount,
    payment_no: e.paymentNo || null,
    payment_date: e.paymentDate,
    unpaid: e.unpaid,
    source: "yardi_payee_ledger",
    import_batch: batch,
  }));
  const carried = carryCostTypes(typed, parsed, ledgerKey);
  const toInsert = carried.rows;
  for (let i = 0; i < toInsert.length; i += 200) {
    const { error } = await supabase.from("cost_entries").insert(toInsert.slice(i, i + 200));
    if (error) fail(error.message);
  }
  const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const q = new URLSearchParams({
    imported: String(toInsert.length),
    total: money(toInsert.reduce((s, e) => s + e.amount, 0)),
    left_out: String(ledger.entries.length - picked.length),
  });
  const dupList = [...dups.keys()].map((i) => {
    const e = picked[i];
    return `${e.vendor} ${e.invoiceNo} ${money(e.amount)}${e.date ? ` (${e.date})` : ""}`;
  });
  if (dupList.length) q.set("dups", dupList.slice(0, 15).join("|"));
  if (carried.kept) q.set("types_kept", String(carried.kept));
  if (carried.unsure) q.set("types_unsure", String(carried.unsure));
  revalidatePath(`/projects/${projectId}`);
  redirect(`/projects/${projectId}/budget?${q}`);
}
