import type { createClient } from "./supabase/server";
import { loadBudget, type BudgetRow } from "./budget";
import { round2 } from "./estimate-math";
import { countsAsJobCost } from "./cost-groups";
import type { DocLink } from "./files";
import type { SplitPart } from "./bill-split";
import { waiverName, type LienWaiver } from "./waivers";

type DB = Awaited<ReturnType<typeof createClient>>;

export type DrawRow = BudgetRow & { previous: number; current: number; toDate: number; balance: number };
export type Draw = {
  id: string;
  project_id: string;
  number: number;
  status: string;
  draw_date: string;
  period_end: string | null;
  payer: string | null;
  retainage_pct: number;
  funded_amount: number | null;
  funded_date: string | null;
  notes: string | null;
};

/** The continuation sheet (G703 style): each budget line with previous, this and to-date amounts. */
export async function drawSheet(supabase: DB, projectId: string, draw: Draw) {
  const [budget, { data: allDraws }] = await Promise.all([
    loadBudget(supabase, projectId),
    supabase.from("draws").select("id, number, status, period_end, draw_date").eq("project_id", projectId),
  ]);
  const earlierDraws = (allDraws ?? []).filter((d) => (d.status === "submitted" || d.status === "funded") && (d.number as number) < draw.number);
  const earlier = earlierDraws.map((d) => d.id as string);
  const [{ data: mine }, { data: prev }] = await Promise.all([
    supabase.from("draw_lines").select("budget_line_id, amount").eq("draw_id", draw.id),
    earlier.length
      ? supabase.from("draw_lines").select("budget_line_id, amount").in("draw_id", earlier)
      : Promise.resolve({ data: [] as { budget_line_id: string; amount: number }[] }),
  ]);
  const thisBy = new Map((mine ?? []).map((l) => [l.budget_line_id as string, Number(l.amount)]));
  const prevBy = new Map<string, number>();
  for (const l of prev ?? []) prevBy.set(l.budget_line_id as string, (prevBy.get(l.budget_line_id as string) ?? 0) + Number(l.amount));

  // Every line, Not job cost ones too, so amounts already drawn on them stay on the sheet.
  const rows: DrawRow[] = budget.allRows
    .filter((r) => r.id)
    .map((r) => {
      const previous = round2(prevBy.get(r.id!) ?? 0);
      const current = round2(thisBy.get(r.id!) ?? 0);
      const toDate = round2(previous + current);
      return { ...r, previous, current, toDate, balance: round2(r.budget - toDate) };
    });
  const total = (k: "budget" | "actual" | "previous" | "current" | "toDate" | "balance") => round2(rows.reduce((s, r) => s + r[k], 0));
  const retainage = round2((total("current") * Number(draw.retainage_pct)) / 100);

  // The period this draw covers: after the last earlier draw's cutoff, up to this one's.
  const last = earlierDraws.sort((a, b) => (b.number as number) - (a.number as number))[0];
  const from = last ? ((last.period_end as string | null) ?? (last.draw_date as string)) : null;
  const to = draw.period_end ?? draw.draw_date;
  return { rows, total, retainage, requested: round2(total("current") - retainage), from, to };
}

export type BackupItem = {
  id: string;
  entry_date: string | null;
  vendor: string | null;
  invoice_no: string | null;
  description: string | null;
  category: string | null;
  amount: number;
  sub_invoice_id: string | null;
  sub_id: string | null;
  waiver_status: string | null;
  docs: DocLink[];
};

/** Every job cost (Not job cost left out) dated in the draw's period, with the sub's invoice and lien waiver files where we have them. */
export async function drawBackup(supabase: DB, projectId: string, from: string | null, to: string) {
  let q = supabase
    .from("cost_entries")
    .select("id, entry_date, vendor, invoice_no, description, category, cost_type, amount")
    .eq("project_id", projectId)
    .lte("entry_date", to);
  if (from) q = q.gt("entry_date", from);
  const { data: allCosts } = await q.order("entry_date");
  const costs = (allCosts ?? []).filter((c) => countsAsJobCost(c as { category: string | null; cost_type: string | null }));
  const ids = (costs ?? []).map((c) => c.id as string);
  const [{ data: invs }, { data: costDocs }] = ids.length
    ? await Promise.all([
        supabase.from("sub_invoices").select("id, cost_entry_id, waiver_status, sub_id, split").eq("project_id", projectId).not("cost_entry_id", "is", null),
        supabase.from("documents").select("id, file_name, sub_invoice_id, doc_kind, cost_entry_id").in("cost_entry_id", ids),
      ])
    : [{ data: [] }, { data: [] }];
  type Inv = { id: string; waiver_status: string | null; sub_id: string };
  // A bill split by trade has a cost for each part, and every part needs the bill's files.
  const invByCost = new Map(
    (invs ?? []).flatMap((i) => [i.cost_entry_id as string, ...((i.split as SplitPart[] | null) ?? []).map((p) => p.cost_entry_id)].map((cost) => [cost, i as Inv] as const)),
  );
  const invIds = [...new Set(ids.map((id) => invByCost.get(id)?.id).filter((id) => id !== undefined))];
  // Waivers aren't linked to the cost, so pick them up through the invoice.
  const [{ data: uploaded }, { data: signed }] = invIds.length
    ? await Promise.all([
        supabase.from("documents").select("id, file_name, sub_invoice_id, doc_kind").in("sub_invoice_id", invIds).in("doc_kind", ["waiver", "supplier_waiver"]),
        supabase.from("lien_waivers").select("id, kind, final, sub_invoice_id, signed_how, document_id, voided_at").in("sub_invoice_id", invIds).order("signed_at"),
      ])
    : [{ data: [] }, { data: [] }];
  // Good ones only. Signed in the portal count too (href set: they aren't uploaded files).
  const good = (signed ?? []).filter((w) => !w.voided_at);
  const voidFiles = new Set((signed ?? []).filter((w) => w.voided_at).map((w) => w.document_id as string | null));
  const waivers: DocLink[] = [
    ...((uploaded ?? []) as DocLink[])
      .filter((d) => !voidFiles.has(d.id))
      .map((d) => (d.doc_kind === "supplier_waiver" ? { ...d, doc_kind: "waiver", file_name: `From supplier - ${d.file_name}` } : d)),
    ...good.filter((w) => w.signed_how === "portal").map((w) => ({
      id: w.id as string,
      file_name: `Signed ${waiverName(w as unknown as LienWaiver).toLowerCase()}`,
      sub_invoice_id: w.sub_invoice_id as string,
      doc_kind: "waiver",
      href: `/waivers/${w.id as string}`,
    })),
  ];

  const items: BackupItem[] = (costs ?? []).map((c) => {
    const inv = invByCost.get(c.id as string);
    const docs = [
      ...((costDocs ?? []) as (DocLink & { cost_entry_id: string })[]).filter((d) => (d.cost_entry_id === c.id || (inv && d.sub_invoice_id === inv.id && d.doc_kind !== "waiver")) && d.doc_kind !== "supplier_waiver"),
      ...(inv ? waivers.filter((d) => d.sub_invoice_id === inv.id) : []),
    ];
    return {
      id: c.id as string,
      entry_date: c.entry_date as string | null,
      vendor: c.vendor as string | null,
      invoice_no: c.invoice_no as string | null,
      description: c.description as string | null,
      category: c.category as string | null,
      amount: Number(c.amount),
      sub_invoice_id: inv?.id ?? null,
      sub_id: inv?.sub_id ?? null,
      waiver_status: inv ? (inv.waiver_status ?? "none") : null,
      docs,
    };
  });
  return { items, total: round2(items.reduce((s, i) => s + i.amount, 0)) };
}

const cell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : String(v);
  // Text that starts like a formula could run in Excel; numbers are fine as they are.
  if (typeof v === "string" && /^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (vals: unknown[]) => vals.map(cell).join(",");

export type SubPaperwork = { id: string; name: string; insurance_expires: string | null; insurance: DocLink | null };

/** Insurance on file for the subs paid in this draw (lenders usually ask). */
export async function subPaperwork(supabase: DB, subIds: string[]): Promise<SubPaperwork[]> {
  const ids = [...new Set(subIds)];
  if (!ids.length) return [];
  const [{ data: subs }, { data: docs }] = await Promise.all([
    supabase.from("subs").select("id, name, insurance_expires").in("id", ids),
    supabase.from("documents").select("id, file_name, sub_invoice_id, doc_kind, sub_id, created_at").in("sub_id", ids).eq("doc_kind", "insurance").order("created_at", { ascending: false }),
  ]);
  return (subs ?? [])
    .map((s) => ({
      id: s.id as string,
      name: s.name as string,
      insurance_expires: s.insurance_expires as string | null,
      insurance: ((docs ?? []) as (DocLink & { sub_id: string })[]).find((d) => d.sub_id === s.id) ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const WAIVER_TEXT: Record<string, string> = {
  none: "No waiver",
  conditional: "Conditional waiver",
  unconditional: "Unconditional waiver",
};

/** Short, safe file name piece. */
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
