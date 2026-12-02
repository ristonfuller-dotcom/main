import { round2 } from "./estimate-math";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

export type ClientInvoice = {
  id: string; project_id: string; number: number; invoice_date: string; due_date: string | null;
  status: "draft" | "sent" | "paid" | "void"; notes: string | null; sent_at: string | null;
};
export type InvoiceLine = { id: string; invoice_id: string; description: string; amount: number; change_order_id: string | null; sort: number };
export type Payment = { id: string; invoice_id: string; amount: number; paid_date: string; method: string | null; reference: string | null };

export const INV_STATUS_LABEL: Record<ClientInvoice["status"], string> = { draft: "Draft", sent: "Sent", paid: "Paid", void: "Void" };
export const INV_BADGE: Record<ClientInvoice["status"], string> = { draft: "draft", sent: "sent", paid: "signed", void: "done" };

export type InvoiceWithTotals = ClientInvoice & { total: number; paid: number; balance: number };

/** All of a job's client invoices with totals, plus billed / paid / left to bill for the job. */
export async function loadInvoices(supabase: DB, projectId: string) {
  const { data: invs } = await supabase.from("client_invoices").select("*").eq("project_id", projectId).order("number");
  const list = (invs ?? []) as ClientInvoice[];
  const ids = list.map((i) => i.id);
  const [{ data: lines }, { data: pays }] = ids.length
    ? await Promise.all([
        supabase.from("client_invoice_lines").select("*").in("invoice_id", ids).order("sort"),
        supabase.from("client_payments").select("*").in("invoice_id", ids).order("paid_date"),
      ])
    : [{ data: [] }, { data: [] }];
  const L = (lines ?? []) as InvoiceLine[];
  const P = (pays ?? []) as Payment[];
  const invoices: InvoiceWithTotals[] = list.map((i) => {
    const total = round2(L.filter((l) => l.invoice_id === i.id).reduce((s, l) => s + Number(l.amount), 0));
    const paid = round2(P.filter((p) => p.invoice_id === i.id).reduce((s, p) => s + Number(p.amount), 0));
    return { ...i, total, paid, balance: round2(total - paid) };
  });
  const live = invoices.filter((i) => i.status !== "void" && i.status !== "draft");
  return {
    invoices,
    lines: L,
    payments: P,
    billed: round2(live.reduce((s, i) => s + i.total, 0)),
    received: round2(live.reduce((s, i) => s + i.paid, 0)),
    billedCoIds: new Set(
      L.filter((l) => l.change_order_id && invoices.find((i) => i.id === l.invoice_id)?.status !== "void").map((l) => l.change_order_id!),
    ),
  };
}
