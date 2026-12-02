import "server-only";
import { billPayload, invoicePayload, qboClient, type BillInput, type InvoiceInput } from "./qbo";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

async function synced(supabase: DB, entity: string): Promise<Set<string>> {
  const { data } = await supabase.from("qbo_links").select("local_id, qbo_id").eq("entity", entity);
  return new Set((data ?? []).filter((r) => r.qbo_id).map((r) => r.local_id as string));
}

/** Approved or paid sub invoices, as bills. */
export async function gatherBills(supabase: DB, onlyUnsent: boolean): Promise<(BillInput & { id: string })[]> {
  const [{ data: invs }, { data: subs }, { data: projects }, { data: contracts }, done] = await Promise.all([
    supabase.from("sub_invoices").select("*").in("status", ["approved", "paid"]).order("invoice_date"),
    supabase.from("subs").select("id, name"),
    supabase.from("projects").select("id, name"),
    supabase.from("subcontracts").select("id, title"),
    onlyUnsent ? synced(supabase, "sub_invoice") : Promise.resolve(new Set<string>()),
  ]);
  const sub = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const job = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const title = new Map((contracts ?? []).map((c) => [c.id as string, c.title as string]));
  return (invs ?? [])
    .filter((i) => !done.has(i.id as string))
    .map((i) => ({
      id: i.id as string,
      vendor: sub.get(i.sub_id as string) ?? "Unknown sub",
      job: job.get(i.project_id as string) ?? "Job",
      date: i.invoice_date as string,
      docNumber: (i.invoice_no as string | null) ?? null,
      amount: Number(i.amount),
      description: [title.get(i.subcontract_id as string), i.description].filter(Boolean).join(": "),
    }));
}

/** Sent or paid client invoices. */
export async function gatherInvoices(supabase: DB, onlyUnsent: boolean): Promise<(InvoiceInput & { id: string })[]> {
  const [{ data: invs }, { data: projects }, { data: clients }, done] = await Promise.all([
    supabase.from("client_invoices").select("*").in("status", ["sent", "paid"]).order("invoice_date"),
    supabase.from("projects").select("id, name, number, client_id"),
    supabase.from("clients").select("id, name"),
    onlyUnsent ? synced(supabase, "client_invoice") : Promise.resolve(new Set<string>()),
  ]);
  const list = (invs ?? []).filter((i) => !done.has(i.id as string));
  const ids = list.map((i) => i.id as string);
  const { data: lines } = ids.length
    ? await supabase.from("client_invoice_lines").select("invoice_id, description, amount, sort").in("invoice_id", ids).order("sort")
    : { data: [] as { invoice_id: string; description: string; amount: number }[] };
  const proj = new Map((projects ?? []).map((p) => [p.id as string, p]));
  const client = new Map((clients ?? []).map((c) => [c.id as string, c.name as string]));
  return list.map((i) => {
    const p = proj.get(i.project_id as string);
    return {
      id: i.id as string,
      customer: (p?.client_id && client.get(p.client_id as string)) || (p?.name as string) || "Customer",
      date: i.invoice_date as string,
      dueDate: (i.due_date as string | null) ?? null,
      docNumber: `${p?.number ?? ""}-${i.number}`,
      lines: (lines ?? []).filter((l) => l.invoice_id === i.id).map((l) => ({ description: l.description as string, amount: Number(l.amount) })),
    };
  });
}

/** Sends everything not sent yet. Returns counts and the first error, if any. */
export async function sendAllToQuickBooks(supabase: DB): Promise<{ bills: number; invoices: number; errors: string[] }> {
  const qb = await qboClient(supabase);
  const errors: string[] = [];
  const record = (entity: string, localId: string, qboId: string | null, error: string | null) =>
    supabase.from("qbo_links").upsert(
      { entity, local_id: localId, qbo_id: qboId, synced_at: new Date().toISOString(), error },
      { onConflict: "entity,local_id" },
    );

  let bills = 0;
  const billList = await gatherBills(supabase, true);
  if (billList.length) {
    const accountId = await qb.byName("Account", qb.conn.expense_account);
    for (const b of billList) {
      try {
        const [vendorId, jobCustomerId] = await Promise.all([qb.findOrCreate("Vendor", b.vendor), qb.findOrCreate("Customer", b.job)]);
        const r = await qb.call<{ Bill: { Id: string } }>("POST", "/bill", billPayload(b, { vendorId, accountId, jobCustomerId }));
        await record("sub_invoice", b.id, r.Bill.Id, null);
        bills++;
      } catch (e) {
        errors.push(`${b.vendor} ${b.docNumber ?? ""}: ${(e as Error).message}`);
        await record("sub_invoice", b.id, null, (e as Error).message);
      }
    }
  }

  let invoices = 0;
  const invList = await gatherInvoices(supabase, true);
  if (invList.length) {
    const itemId = await qb.byName("Item", qb.conn.income_item);
    for (const i of invList) {
      try {
        const customerId = await qb.findOrCreate("Customer", i.customer);
        const r = await qb.call<{ Invoice: { Id: string } }>("POST", "/invoice", invoicePayload(i, { customerId, itemId }));
        await record("client_invoice", i.id, r.Invoice.Id, null);
        invoices++;
      } catch (e) {
        errors.push(`Invoice ${i.docNumber}: ${(e as Error).message}`);
        await record("client_invoice", i.id, null, (e as Error).message);
      }
    }
  }
  return { bills, invoices, errors };
}
