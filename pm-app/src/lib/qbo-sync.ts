import "server-only";
import { billPayload, invoicePayload, qboClient, type BillInput, type InvoiceInput } from "./qbo";
import type { createClient } from "./supabase/server";
import { todayLocal } from "./format";
import { paymentFromQbo, paymentsByBill, type QboBillPayment, type SubPaySetup } from "./ach";
import { emailInvoiceStatus } from "./sub-emails";

type DB = Awaited<ReturnType<typeof createClient>>;

async function clientNames(supabase: DB, projects: { id: unknown; client_id?: unknown }[]): Promise<Map<string, string>> {
  const ids = [...new Set(projects.map((p) => p.client_id as string | null).filter(Boolean))] as string[];
  if (!ids.length) return new Map();
  const { data } = await supabase.from("clients").select("id, name").in("id", ids);
  const name = new Map((data ?? []).map((c) => [c.id as string, c.name as string]));
  return new Map(projects.filter((p) => p.client_id).map((p) => [p.id as string, name.get(p.client_id as string) ?? ""]));
}

async function synced(supabase: DB, entity: string): Promise<Set<string>> {
  const { data } = await supabase.from("qbo_links").select("local_id, qbo_id").eq("entity", entity);
  return new Set((data ?? []).filter((r) => r.qbo_id).map((r) => r.local_id as string));
}

/** Approved or paid sub invoices, as bills. */
export async function gatherBills(supabase: DB, onlyUnsent: boolean): Promise<(BillInput & { id: string })[]> {
  const [{ data: invs }, { data: subs }, { data: projects }, { data: contracts }, done] = await Promise.all([
    supabase.from("sub_invoices").select("*").in("status", ["approved", "paid"]).order("invoice_date"),
    supabase.from("subs").select("id, name"),
    supabase.from("projects").select("id, name, client_id"),
    supabase.from("subcontracts").select("id, title"),
    onlyUnsent ? synced(supabase, "sub_invoice") : Promise.resolve(new Set<string>()),
  ]);
  const sub = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const job = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const clientOf = await clientNames(supabase, projects ?? []);
  const title = new Map((contracts ?? []).map((c) => [c.id as string, c.title as string]));
  return (invs ?? [])
    .filter((i) => !done.has(i.id as string))
    .map((i) => ({
      id: i.id as string,
      vendor: sub.get(i.sub_id as string) ?? "Unknown sub",
      job: job.get(i.project_id as string) ?? "Job",
      client: clientOf.get(i.project_id as string) ?? null,
      date: i.invoice_date as string,
      docNumber: (i.invoice_no as string | null) ?? null,
      // Pay what's due now; retainage held goes over later as its own release bill.
      amount: Math.round((Number(i.amount) - Number(i.retainage_held ?? 0)) * 100) / 100,
      description: [title.get(i.subcontract_id as string), i.description].filter(Boolean).join(": ") +
        (Number(i.retainage_held ?? 0) > 0 ? ` (invoice ${Number(i.amount).toFixed(2)} less retainage ${Number(i.retainage_held).toFixed(2)})` : ""),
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
      // The job is the QuickBooks customer (under its client), same as on the bills.
      customer: (p?.name as string) || "Customer",
      client: (p?.client_id && client.get(p.client_id as string)) || null,
      date: i.invoice_date as string,
      dueDate: (i.due_date as string | null) ?? null,
      docNumber: `${p?.number ?? ""}-${i.number}`,
      lines: (lines ?? []).filter((l) => l.invoice_id === i.id).map((l) => ({ description: l.description as string, amount: Number(l.amount) })),
    };
  });
}

/** Sends everything not sent yet. Returns counts and the first error, if any. */
export async function sendAllToQuickBooks(supabase: DB): Promise<{ bills: number; invoices: number; errors: string[]; paidBills: number; paidInvoices: number }> {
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
        const vendorId = await qb.findOrCreate("Vendor", b.vendor);
        const jobCustomerId = await qb.findOrCreateJob(b.job, b.client ?? null);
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
        const customerId = await qb.findOrCreateJob(i.customer, i.client ?? null);
        const r = await qb.call<{ Invoice: { Id: string } }>("POST", "/invoice", invoicePayload(i, { customerId, itemId }));
        await record("client_invoice", i.id, r.Invoice.Id, null);
        invoices++;
      } catch (e) {
        errors.push(`Invoice ${i.docNumber}: ${(e as Error).message}`);
        await record("client_invoice", i.id, null, (e as Error).message);
      }
    }
  }
  const paid = await pullPaymentsFromQuickBooks(supabase, qb).catch((e) => {
    errors.push(`Checking payments: ${(e as Error).message}`);
    return { bills: 0, invoices: 0 };
  });
  return { bills, invoices, errors, paidBills: paid.bills, paidInvoices: paid.invoices };
}

/**
 * Money moves in QuickBooks. Bring the result back: a bill paid in full there
 * marks the sub invoice paid here; a payment on an invoice there is recorded
 * here so the job and the client portal show it.
 */
export async function pullPaymentsFromQuickBooks(supabase: DB, qb: Awaited<ReturnType<typeof qboClient>>) {
  const today = todayLocal();
  const { data: links } = await supabase.from("qbo_links").select("entity, local_id, qbo_id");
  const real = (links ?? []).filter((l) => l.qbo_id && l.qbo_id !== "csv");
  let bills = 0;
  let invoices = 0;

  const billLinks = real.filter((l) => l.entity === "sub_invoice");
  if (billLinks.length) {
    const { data: open } = await supabase
      .from("sub_invoices")
      .select("id, sub_id, invoice_date")
      .eq("status", "approved")
      .in("id", billLinks.map((l) => l.local_id as string));
    const openRow = new Map((open ?? []).map((r) => [r.id as string, r as { id: string; sub_id: string; invoice_date: string }]));
    const pending = billLinks.filter((l) => openRow.has(l.local_id as string));
    if (pending.length) {
      const bal = await qb.balances("Bill", pending.map((l) => l.qbo_id as string));
      const paidLinks = pending.filter((l) => bal.get(l.qbo_id as string)?.balance === 0);
      if (paidLinks.length) {
        // The payment itself: its date, check # or direct deposit (Bill Pay ACH).
        const since = paidLinks.map((l) => openRow.get(l.local_id as string)!.invoice_date).sort()[0];
        const payments = await qb
          .query<QboBillPayment>("BillPayment", `TxnDate >= '${since}' ORDERBY TxnDate DESC MAXRESULTS 1000`)
          .catch(() => [] as QboBillPayment[]);
        const byBill = paymentsByBill(payments);
        const subIds = [...new Set(paidLinks.map((l) => openRow.get(l.local_id as string)!.sub_id))];
        const { data: subs } = await supabase.from("subs").select("id, pay_method, ach_status").in("id", subIds);
        const setup = new Map((subs ?? []).map((x) => [x.id as string, x as unknown as SubPaySetup]));
        for (const l of paidLinks) {
          const row = openRow.get(l.local_id as string)!;
          const pay = paymentFromQbo(byBill.get(l.qbo_id as string), setup.get(row.sub_id), today);
          const { data: done } = await supabase.from("sub_invoices").update({ status: "paid", ...pay }).eq("id", row.id).eq("status", "approved").select("id");
          if (done?.length) {
            bills++;
            await emailInvoiceStatus(row.id);
          }
        }
      }
    }
  }

  const invLinks = real.filter((l) => l.entity === "client_invoice");
  if (invLinks.length) {
    const { data: open } = await supabase.from("client_invoices").select("id").eq("status", "sent").in("id", invLinks.map((l) => l.local_id as string));
    const openIds = new Set((open ?? []).map((r) => r.id as string));
    const pending = invLinks.filter((l) => openIds.has(l.local_id as string));
    if (pending.length) {
      const bal = await qb.balances("Invoice", pending.map((l) => l.qbo_id as string));
      const { data: pays } = await supabase.from("client_payments").select("invoice_id, amount").in("invoice_id", pending.map((l) => l.local_id as string));
      for (const l of pending) {
        const b = bal.get(l.qbo_id as string);
        if (!b) continue;
        const paidThere = Math.round((b.total - b.balance) * 100);
        const paidHere = Math.round((pays ?? []).filter((p) => p.invoice_id === l.local_id).reduce((s, p) => s + Number(p.amount), 0) * 100);
        if (paidThere > paidHere) {
          const { error } = await supabase.from("client_payments").insert({
            invoice_id: l.local_id, amount: (paidThere - paidHere) / 100, paid_date: today, method: "QuickBooks", reference: `QuickBooks invoice ${l.qbo_id}`,
          });
          if (!error) invoices++;
        }
      }
    }
  }
  return { bills, invoices };
}
