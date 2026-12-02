// Everything in the app that should show up on the bank statement.
import "server-only";
import type { createClient } from "@/lib/supabase/server";
import type { BookItem, MatchKind } from "./match";

type DB = Awaited<ReturnType<typeof createClient>>;
type R = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** All records, with the ones already matched to a bank line flagged. */
export async function loadBookItems(supabase: DB): Promise<{ items: BookItem[]; used: Set<string> }> {
  const [subs, projects, inv, draws, pays, costs, book, matched] = await Promise.all([
    supabase.from("subs").select("id, name"),
    supabase.from("projects").select("id, name"),
    supabase.from("sub_invoices").select("id, sub_id, project_id, invoice_no, amount, paid_date, status").eq("status", "paid"),
    supabase.from("draws").select("id, project_id, number, funded_amount, funded_date, payer, status").eq("status", "funded"),
    supabase.from("client_payments").select("id, invoice_id, amount, paid_date, method, reference"),
    supabase.from("cost_entries").select("id, project_id, entry_date, vendor, invoice_no, amount, source").neq("source", "sub_invoice"),
    supabase.from("bank_book_entries").select("*"),
    supabase.from("bank_lines").select("match_kind, match_id"),
  ]);
  const subName = new Map(((subs.data ?? []) as R[]).map((r) => [r.id as string, r.name as string]));
  const projName = new Map(((projects.data ?? []) as R[]).map((r) => [r.id as string, r.name as string]));
  const invIds = ((pays.data ?? []) as R[]).map((p) => p.invoice_id as string);
  const { data: cinv } = invIds.length
    ? await supabase.from("client_invoices").select("id, project_id, number").in("id", invIds)
    : { data: [] };
  const cinvMap = new Map(((cinv ?? []) as R[]).map((r) => [r.id as string, r]));
  const items: BookItem[] = [];
  for (const r of (inv.data ?? []) as R[]) {
    if (!r.paid_date) continue;
    const sub = subName.get(r.sub_id as string) ?? "Sub";
    items.push({ kind: "sub_invoice", id: r.id as string, date: r.paid_date as string, amount: -Number(r.amount), checkNo: null, name: sub,
      label: `Paid ${sub}${r.invoice_no ? ` #${r.invoice_no}` : ""} · ${projName.get(r.project_id as string) ?? ""}` });
  }
  for (const r of (draws.data ?? []) as R[]) {
    if (!r.funded_date || !r.funded_amount) continue;
    items.push({ kind: "draw", id: r.id as string, date: r.funded_date as string, amount: Number(r.funded_amount), checkNo: null, name: s(r.payer),
      label: `Draw ${r.number} funded · ${projName.get(r.project_id as string) ?? ""}` });
  }
  for (const r of (pays.data ?? []) as R[]) {
    const i = cinvMap.get(r.invoice_id as string);
    items.push({ kind: "client_payment", id: r.id as string, date: r.paid_date as string, amount: Number(r.amount), checkNo: s(r.reference)?.match(/^\d{3,7}$/)?.[0] ?? null, name: null,
      label: `Client payment, invoice #${i?.number ?? "?"} · ${projName.get(i?.project_id as string) ?? ""}` });
  }
  for (const r of (costs.data ?? []) as R[]) {
    if (!r.entry_date) continue;
    items.push({ kind: "cost_entry", id: r.id as string, date: r.entry_date as string, amount: -Number(r.amount), checkNo: null, name: s(r.vendor),
      label: `Cost: ${r.vendor ?? "?"}${r.invoice_no ? ` #${r.invoice_no}` : ""} · ${projName.get(r.project_id as string) ?? ""}` });
  }
  for (const r of (book.data ?? []) as R[]) {
    const amt = Number(r.amount);
    items.push({ kind: "book_entry", id: r.id as string, date: r.entry_date as string, amount: amt, eitherWay: r.either_way === true,
      checkNo: s(r.check_no), name: s(r.payee), label: `${r.source === "yardi" ? "Yardi" : "Register"}: ${r.payee ?? r.description ?? ""}` });
  }
  const used = new Set(((matched.data ?? []) as R[]).filter((r) => r.match_id).map((r) => `${r.match_kind}${r.match_id}`));
  return { items, used };
}

export const KIND_LABEL: Record<MatchKind, string> = {
  sub_invoice: "Sub payment",
  draw: "Draw",
  client_payment: "Client payment",
  cost_entry: "Cost",
  book_entry: "Register",
};
