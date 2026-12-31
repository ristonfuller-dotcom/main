import "server-only";
import crypto from "crypto";
import { billPayload, invoicePayload, qboClient, qboConfig, type BillInput, type BillLine, type InvoiceInput } from "./qbo";
import type { createClient } from "./supabase/server";
import { tradeAccount } from "./qbo-trades";
import type { SplitPart } from "./bill-split";
import { localDate, todayLocal } from "./format";
import { paymentFromQbo, paymentsByBill, type QboBillPayment, type SubPaySetup } from "./ach";
import { emailInvoiceStatus } from "./sub-emails";

type DB = Awaited<ReturnType<typeof createClient>>;

/** A read that has to work. A failed read must never count as "nothing there". */
export function must<T>(res: { data: T[] | null; error: { message: string } | null }, what: string): T[] {
  if (res.error) throw new Error(`Couldn't read ${what}: ${res.error.message}`);
  return res.data ?? [];
}

/** The same id for the same bill or invoice every time, so QuickBooks never makes it twice. */
export function qboRequestId(entity: string, localId: string): string {
  return crypto.createHash("sha256").update(`${entity}:${localId}`).digest("hex").slice(0, 36);
}

async function clientNames(supabase: DB, projects: { id: unknown; client_id?: unknown }[]): Promise<Map<string, string>> {
  const ids = [...new Set(projects.map((p) => p.client_id as string | null).filter(Boolean))] as string[];
  if (!ids.length) return new Map();
  const data = must(await supabase.from("clients").select("id, name").in("id", ids), "clients");
  const name = new Map(data.map((c) => [c.id as string, c.name as string]));
  return new Map(projects.filter((p) => p.client_id).map((p) => [p.id as string, name.get(p.client_id as string) ?? ""]));
}

async function synced(supabase: DB, entity: string): Promise<Set<string>> {
  // If this read failed and counted as "nothing sent yet", everything would go to QuickBooks twice.
  const data = must(await supabase.from("qbo_links").select("local_id, qbo_id").eq("entity", entity), "what was already sent to QuickBooks");
  return new Set(data.filter((r) => r.qbo_id).map((r) => r.local_id as string));
}

/**
 * Every job goes to QuickBooks, new ones too. Left out: test jobs, the owner's Test Sub,
 * and any job the owner left out in Settings.
 */
export async function goesToQuickBooks(supabase: DB): Promise<(projectId: unknown, subId?: unknown) => boolean> {
  const { data, error } = await supabase.rpc("qbo_status");
  const st = data as { left_out_job_ids?: string[]; test_job_ids?: string[]; test_sub_ids?: string[] } | null;
  // Without the full list a test bill could reach the real books, so stop.
  if (error || !st?.left_out_job_ids || !st.test_job_ids || !st.test_sub_ids) {
    throw new Error(`Couldn't read which jobs to leave out of QuickBooks: ${error?.message ?? "no answer"}`);
  }
  const jobs = new Set([...st.left_out_job_ids, ...st.test_job_ids]);
  const subs = new Set(st.test_sub_ids);
  return (projectId, subId) => !jobs.has(projectId as string) && !subs.has(subId as string);
}

/** A line's account by name. Null = no trade we know, so the account picked in Settings. */
type TradeLine = BillLine & { tradeAccount: string | null };
export type TradeBill = Omit<BillInput, "lines"> & { id: string; unresolved: boolean; lines: TradeLine[] };

/** Approved or paid sub invoices, as bills: one line each, or one per trade when the bill was split. */
export async function gatherBills(supabase: DB, onlyUnsent: boolean): Promise<TradeBill[]> {
  const [invRes, subsRes, projectsRes, contractsRes, scopesRes, done, goes] = await Promise.all([
    supabase.from("sub_invoices").select("*").in("status", ["approved", "paid"]).order("invoice_date"),
    supabase.from("subs").select("id, name, trade"),
    supabase.from("projects").select("id, name, client_id"),
    supabase.from("subcontracts").select("id, title, scope_id"),
    supabase.from("scopes").select("id, trade"),
    onlyUnsent ? synced(supabase, "sub_invoice") : Promise.resolve(new Set<string>()),
    goesToQuickBooks(supabase),
  ]);
  // Names become the QuickBooks vendor and job: a failed read must not send a bill to "Unknown sub".
  const invs = must(invRes, "sub invoices");
  const subs = must(subsRes, "subs");
  const projects = must(projectsRes, "jobs");
  const contracts = must(contractsRes, "subcontracts");
  const scopeTrade = new Map(must(scopesRes, "bid packages").map((s) => [s.id as string, s.trade as string | null]));
  const subTrade = new Map(subs.map((s) => [s.id as string, s.trade as string | null]));
  const contractScope = new Map(contracts.map((c) => [c.id as string, c.scope_id as string | null]));
  const sub = new Map(subs.map((s) => [s.id as string, s.name as string]));
  const job = new Map(projects.map((p) => [p.id as string, p.name as string]));
  const clientOf = await clientNames(supabase, projects);
  const title = new Map(contracts.map((c) => [c.id as string, c.title as string]));
  return invs
    .filter((i) => !done.has(i.id as string) && goes(i.project_id, i.sub_id))
    .map((i) => {
      const own = tradeAccount(
        scopeTrade.get(contractScope.get(i.subcontract_id as string) ?? ""),
        title.get(i.subcontract_id as string),
        subTrade.get(i.sub_id as string),
      );
      const what = [title.get(i.subcontract_id as string), i.description].filter(Boolean).join(": ");
      const parts = (i.split as SplitPart[] | null) ?? [{ account: null, category: null, amount: Number(i.amount), held: Number(i.retainage_held ?? 0) }];
      const cents = (n: number) => Math.round(n * 100) / 100;
      // Pay what's due now; retainage held goes over later as its own release bill.
      const lines = parts
        .map((p) => {
          const held = Number(p.held ?? 0);
          return {
            tradeAccount: p.account ?? own,
            amount: cents(Number(p.amount) - held),
            description: `${p.account ? `${p.account}: ` : ""}${what}${held > 0 ? ` (${i.split ? "part" : "invoice"} ${Number(p.amount).toFixed(2)} less retainage ${held.toFixed(2)})` : ""}`,
          };
        })
        .filter((l) => l.amount !== 0);
      return {
        id: i.id as string,
        unresolved: !sub.has(i.sub_id as string) || !job.has(i.project_id as string),
        vendor: sub.get(i.sub_id as string) ?? "Unknown sub",
        job: job.get(i.project_id as string) ?? "Job",
        client: clientOf.get(i.project_id as string) ?? null,
        date: i.invoice_date as string,
        docNumber: (i.invoice_no as string | null) ?? null,
        amount: cents(lines.reduce((t, l) => t + l.amount, 0)),
        lines,
      };
    });
}

/** Sent or paid client invoices. */
export async function gatherInvoices(supabase: DB, onlyUnsent: boolean): Promise<(InvoiceInput & { id: string; unresolved: boolean })[]> {
  const [invRes, projectsRes, clientsRes, done, goes] = await Promise.all([
    supabase.from("client_invoices").select("*").in("status", ["sent", "paid"]).order("invoice_date"),
    supabase.from("projects").select("id, name, number, client_id"),
    supabase.from("clients").select("id, name"),
    onlyUnsent ? synced(supabase, "client_invoice") : Promise.resolve(new Set<string>()),
    goesToQuickBooks(supabase),
  ]);
  const list = must(invRes, "client invoices").filter((i) => !done.has(i.id as string) && goes(i.project_id));
  const ids = list.map((i) => i.id as string);
  // An invoice must never go out with its lines missing.
  const lines = ids.length
    ? must(
        await supabase.from("client_invoice_lines").select("invoice_id, description, amount, sort").in("invoice_id", ids).order("sort"),
        "invoice lines",
      )
    : [];
  const proj = new Map(must(projectsRes, "jobs").map((p) => [p.id as string, p]));
  const client = new Map(must(clientsRes, "clients").map((c) => [c.id as string, c.name as string]));
  return list.map((i) => {
    const p = proj.get(i.project_id as string);
    return {
      id: i.id as string,
      unresolved: !p,
      // The job is the QuickBooks customer (under its client), same as on the bills.
      customer: (p?.name as string) || "Customer",
      client: (p?.client_id && client.get(p.client_id as string)) || null,
      date: i.invoice_date as string,
      dueDate: (i.due_date as string | null) ?? null,
      docNumber: `${p?.number ?? ""}-${i.number}`,
      lines: lines.filter((l) => l.invoice_id === i.id).map((l) => ({ description: l.description as string, amount: Number(l.amount) })),
    };
  });
}

async function record(supabase: DB, entity: string, localId: string, qboId: string | null, error: string | null) {
  const res = await supabase.from("qbo_links").upsert(
    { entity, local_id: localId, qbo_id: qboId, synced_at: new Date().toISOString(), error },
    { onConflict: "entity,local_id" },
  );
  return res.error?.message ?? null;
}

// Made in QuickBooks but not marked sent here: the next send would make it again. Stop and say so.
const unlinked = (what: string, qboId: string, why: string) =>
  `${what} was made in QuickBooks (#${qboId}) but Job Manager couldn't mark it sent (${why}). Sending stopped so nothing is made twice. Check QuickBooks before sending again.`;

/** Sends these approved bills. `stopped` means don't send anything more. */
async function sendBills(supabase: DB, qb: Awaited<ReturnType<typeof qboClient>>, billList: Awaited<ReturnType<typeof gatherBills>>): Promise<{ bills: number; errors: string[]; stopped: boolean }> {
  const errors: string[] = [];
  let bills = 0;
  if (billList.length) {
    for (const b of billList) {
      if (b.unresolved) {
        errors.push(`${b.vendor} ${b.docNumber ?? ""}: its sub or job wasn't found, so it wasn't sent.`);
        continue;
      }
      let qboId: string;
      try {
        const locationId = await qb.locationFor(b.job);
        const accountIds: string[] = [];
        for (const l of b.lines) accountIds.push(await qb.billAccount(l.tradeAccount, !!b.client));
        const vendorId = await qb.findOrCreate("Vendor", b.vendor);
        const jobCustomerId = await qb.findOrCreateJob(b.job, b.client ?? null);
        const r = await qb.call<{ Bill: { Id: string } }>("POST", "/bill", billPayload(b, { vendorId, accountIds, jobCustomerId, locationId }), qboRequestId("sub_invoice", b.id));
        qboId = r.Bill.Id;
      } catch (e) {
        errors.push(`${b.vendor} ${b.docNumber ?? ""}: ${(e as Error).message}`);
        await record(supabase, "sub_invoice", b.id, null, (e as Error).message);
        continue;
      }
      bills++;
      const failed = await record(supabase, "sub_invoice", b.id, qboId, null);
      if (failed) {
        errors.push(unlinked(`${b.vendor} ${b.docNumber ?? ""}`.trim(), qboId, failed));
        return { bills, errors, stopped: true };
      }
    }
  }
  return { bills, errors, stopped: false };
}

/**
 * Right after the owner approves bills: send just those, if automatic sending is on.
 * Returns a short line to show, or null when it's off. Never throws: the approval
 * already happened, and a bill that didn't go stays in the waiting list to send again.
 */
export async function autoSendBills(supabase: DB, ids: string[], isOwner: boolean): Promise<{ note: string; ok: boolean } | null> {
  try {
    const config = qboConfig();
    if (!config || config.sandbox || !ids.length) return null;
    const { data } = await supabase.rpc("qbo_status");
    if (!(data as { auto_send_bills?: boolean } | null)?.auto_send_bills) return null;
    const bills = (await gatherBills(supabase, true)).filter((b) => ids.includes(b.id));
    if (!bills.length) return { ok: true, note: "Not sent to QuickBooks: it's a test, or its job is left out in Settings." };
    // Only an owner may use the saved QuickBooks sign-in.
    if (!isOwner) return { ok: true, note: "An owner still needs to send it to QuickBooks from Bills." };
    const r = await sendBills(supabase, await qboClient(supabase), bills);
    if (r.errors.length) return { ok: false, note: `Approved, but it didn't all reach QuickBooks: ${r.errors.slice(0, 2).join(" · ")}` };
    return { ok: true, note: r.bills === 1 ? "Sent to QuickBooks." : `Sent ${r.bills} bills to QuickBooks.` };
  } catch (e) {
    return { ok: false, note: `Approved, but it didn't reach QuickBooks: ${(e as Error).message} You can send it again from Bills.` };
  }
}

/** For a bill rejected after approval: what to do about the copy in QuickBooks, or null if it never went. */
export async function sentToQuickBooks(supabase: DB, id: string): Promise<string | null> {
  const { data, error } = await supabase.from("qbo_links").select("qbo_id").eq("entity", "sub_invoice").eq("local_id", id);
  if (error) return "Couldn't check whether it's in QuickBooks. Look there, and delete the bill if you find it.";
  return data?.some((r) => r.qbo_id) ? "This bill is already in QuickBooks. Delete it there so it doesn't get paid." : null;
}

/** Sends everything not sent yet. Returns counts and the first error, if any. */
export async function sendAllToQuickBooks(supabase: DB): Promise<{ bills: number; invoices: number; errors: string[]; paidBills: number; paidInvoices: number }> {
  const qb = await qboClient(supabase);
  const sent = await sendBills(supabase, qb, await gatherBills(supabase, true));
  const { bills, errors } = sent;
  if (sent.stopped) return { bills, invoices: 0, errors, paidBills: 0, paidInvoices: 0 };

  let invoices = 0;
  const invList = await gatherInvoices(supabase, true);
  if (invList.length) {
    const itemId = await qb.byName("Item", qb.conn.income_item);
    for (const i of invList) {
      if (i.unresolved) {
        errors.push(`Invoice ${i.docNumber}: its job wasn't found, so it wasn't sent.`);
        continue;
      }
      let qboId: string;
      try {
        const locationId = await qb.locationFor(i.customer);
        const customerId = await qb.findOrCreateJob(i.customer, i.client ?? null);
        const r = await qb.call<{ Invoice: { Id: string } }>("POST", "/invoice", invoicePayload(i, { customerId, itemId, locationId }), qboRequestId("client_invoice", i.id));
        qboId = r.Invoice.Id;
      } catch (e) {
        errors.push(`Invoice ${i.docNumber}: ${(e as Error).message}`);
        await record(supabase, "client_invoice", i.id, null, (e as Error).message);
        continue;
      }
      invoices++;
      const failed = await record(supabase, "client_invoice", i.id, qboId, null);
      if (failed) {
        errors.push(unlinked(`Invoice ${i.docNumber}`, qboId, failed));
        return { bills, invoices, errors, paidBills: 0, paidInvoices: 0 };
      }
    }
  }
  const paid = await pullPaymentsFromQuickBooks(supabase, qb).catch((e) => {
    errors.push(`Checking payments: ${(e as Error).message}`);
    return { bills: 0, invoices: 0, errors: [] as string[] };
  });
  errors.push(...paid.errors);
  return { bills, invoices, errors, paidBills: paid.bills, paidInvoices: paid.invoices };
}

/**
 * Money moves in QuickBooks. Bring the result back: a bill paid in full there
 * marks the sub invoice paid here; a payment on an invoice there is recorded
 * here so the job and the client portal show it.
 */
export async function pullPaymentsFromQuickBooks(supabase: DB, qb: Awaited<ReturnType<typeof qboClient>>) {
  const today = todayLocal();
  const links = must(await supabase.from("qbo_links").select("entity, local_id, qbo_id"), "what was sent to QuickBooks");
  const real = links.filter((l) => l.qbo_id && l.qbo_id !== "csv");
  const errors: string[] = [];
  let bills = 0;
  let invoices = 0;

  const billLinks = real.filter((l) => l.entity === "sub_invoice");
  if (billLinks.length) {
    const open = must(
      await supabase
        .from("sub_invoices")
        .select("id, sub_id, invoice_date, invoice_no, payment_returned_at")
        .eq("status", "approved")
        .in("id", billLinks.map((l) => l.local_id as string)),
      "approved sub invoices",
    );
    const openRow = new Map(open.map((r) => [r.id as string, r as { id: string; sub_id: string; invoice_date: string; invoice_no: string | null; payment_returned_at: string | null }]));
    const pending = billLinks.filter((l) => openRow.has(l.local_id as string));
    if (pending.length) {
      const bal = await qb.balances("Bill", pending.map((l) => l.qbo_id as string));
      // A voided bill also shows nothing owed, but at a $0 total. That isn't paid.
      const paidLinks = pending.filter((l) => {
        const b = bal.get(l.qbo_id as string);
        return !!b && b.balance === 0 && b.total > 0;
      });
      if (paidLinks.length) {
        // The payment itself: its date, check # or direct deposit (Bill Pay ACH).
        // If QuickBooks doesn't answer, the bills stay unpaid here until next time
        // instead of being marked paid with a guessed date and method.
        const since = paidLinks.map((l) => openRow.get(l.local_id as string)!.invoice_date).sort()[0];
        const payments = await qb.query<QboBillPayment>("BillPayment", `TxnDate >= '${since}' ORDERBY TxnDate DESC MAXRESULTS 1000`);
        const byBill = paymentsByBill(payments);
        const subIds = [...new Set(paidLinks.map((l) => openRow.get(l.local_id as string)!.sub_id))];
        const subs = must(await supabase.from("subs").select("id, pay_method, ach_status").in("id", subIds), "subs' pay setup");
        const setup = new Map(subs.map((x) => [x.id as string, x as unknown as SubPaySetup]));
        for (const l of paidLinks) {
          const row = openRow.get(l.local_id as string)!;
          const pay = paymentFromQbo(byBill.get(l.qbo_id as string), setup.get(row.sub_id), today);
          // The payment that came back is still in QuickBooks: don't call the bill paid because of it.
          if (row.payment_returned_at && pay.paid_date <= localDate(row.payment_returned_at)) {
            errors.push(`Invoice ${row.invoice_no ?? "(no number)"} was marked "payment came back" here, but QuickBooks still shows it paid. Void that payment in QuickBooks.`);
            continue;
          }
          const { data: done, error } = await supabase
            .from("sub_invoices")
            .update({ status: "paid", ...pay })
            .eq("id", row.id)
            .eq("status", "approved")
            .select("id");
          if (error) {
            errors.push(`Couldn't mark a bill paid in QuickBooks as paid here: ${error.message}`);
            continue;
          }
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
    const open = must(
      await supabase.from("client_invoices").select("id").eq("status", "sent").in("id", invLinks.map((l) => l.local_id as string)),
      "sent client invoices",
    );
    const openIds = new Set(open.map((r) => r.id as string));
    const pending = invLinks.filter((l) => openIds.has(l.local_id as string));
    if (pending.length) {
      const bal = await qb.balances("Invoice", pending.map((l) => l.qbo_id as string));
      for (const l of pending) {
        const b = bal.get(l.qbo_id as string);
        if (!b) continue;
        const paidThere = Math.round((b.total - b.balance) * 100) / 100;
        if (paidThere <= 0) continue;
        // The database adds up what's recorded here and inserts only the difference, with the
        // invoice locked, so a failed read or two syncs at once can't count money twice.
        const { data: added, error } = await supabase.rpc("record_qbo_payment", {
          p_invoice: l.local_id,
          p_paid_total: paidThere,
          p_paid_date: today,
          p_reference: `QuickBooks invoice ${l.qbo_id}`,
        });
        if (error) errors.push(`Couldn't record a QuickBooks payment here: ${error.message}`);
        else if (Number(added) > 0) invoices++;
      }
    }
  }
  return { bills, invoices, errors };
}
