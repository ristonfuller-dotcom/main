"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { text } from "@/lib/form";
import { gatherBills, gatherInvoices, sendAllToQuickBooks } from "@/lib/qbo-sync";
import { addTradeAccounts, checkConnection, qboConfig, removeConnection } from "@/lib/qbo";
import { createClient } from "@/lib/supabase/server";

const back = (q: string, to?: string | null): never => {
  if (to === "/subs" || to === "/bills") {
    revalidatePath(to);
    redirect(`${to}?${q}`);
  }
  revalidatePath("/settings");
  redirect(`/settings?${q}#quickbooks`);
};

export async function saveQboSettings(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { error } = await supabase
    .from("qbo_connection")
    .update({ expense_account: text(fd, "expense_account") ?? "", income_item: text(fd, "income_item") ?? "", auto_send_bills: fd.get("auto_send_bills") === "on" })
    .eq("id", true);
  back(error ? `qbo_error=${encodeURIComponent(error.message)}` : "qbo=saved");
}

export async function disconnectQbo() {
  await requireOwner();
  const supabase = await createClient();
  let q: string;
  try {
    q = (await removeConnection(supabase)).revoked ? "qbo=disconnected" : "qbo=disconnected-here";
  } catch (e) {
    q = `qbo_error=${encodeURIComponent((e as Error).message)}`;
  }
  back(q);
}

/** Reads the company name and checks the two names below exist. Writes nothing in QuickBooks. */
export async function checkQbo() {
  await requireOwner();
  const supabase = await createClient();
  let q: string;
  try {
    const r = await checkConnection(supabase);
    q = `qbo=checked&qbo_company=${encodeURIComponent(r.company)}${r.missing.length ? `&qbo_missing=${encodeURIComponent(r.missing.join(" and "))}` : ""}${r.tradesMissing ? `&qbo_trades_missing=${r.tradesMissing}` : ""}`;
  } catch (e) {
    q = `qbo_error=${encodeURIComponent((e as Error).message)}`;
  }
  back(q);
}

/** Adds one account per trade in QuickBooks. Only makes the ones that aren't there. */
export async function setUpTradeAccounts() {
  await requireOwner();
  const supabase = await createClient();
  let q: string;
  try {
    const r = await addTradeAccounts(supabase);
    q = `qbo_trades_made=${r.made}${r.wrongType.length ? `&qbo_error=${encodeURIComponent(`Already in QuickBooks as a different type of account, so bills can't use them yet: ${r.wrongType.join(", ")}. Fix the type or rename them there.`)}` : ""}`;
  } catch (e) {
    q = `qbo_error=${encodeURIComponent((e as Error).message)}`;
  }
  back(q);
}

export async function sendToQuickBooks(fd?: FormData) {
  await requireOwner();
  const to = fd ? text(fd, "back") : null;
  // Sending to a practice company would mark real bills as sent, and they'd never reach the real books.
  if (qboConfig()?.sandbox) back(`qbo_error=${encodeURIComponent("This is a practice QuickBooks company, so nothing was sent.")}`, to);
  const supabase = await createClient();
  let q: string;
  try {
    const r = await sendAllToQuickBooks(supabase);
    q = `qbo_sent=${r.bills},${r.invoices},${r.paidBills},${r.paidInvoices}${r.errors.length ? `&qbo_error=${encodeURIComponent(r.errors.slice(0, 3).join(" · "))}` : ""}`;
  } catch (e) {
    q = `qbo_error=${encodeURIComponent((e as Error).message)}`;
  }
  back(q, to);
}

/** After importing the CSV into QuickBooks by hand: remember those as sent. */
export async function markExportedAsSent(fd?: FormData) {
  await requireOwner();
  const to = fd ? text(fd, "back") : null;
  const supabase = await createClient();
  // From the Subs page only the bills were downloaded.
  const [bills, invoices] = await Promise.all([gatherBills(supabase, true), to === "/subs" || to === "/bills" ? Promise.resolve([]) : gatherInvoices(supabase, true)]);
  const now = new Date().toISOString();
  const rows = [
    ...bills.map((b) => ({ entity: "sub_invoice", local_id: b.id, qbo_id: "csv", synced_at: now, error: null })),
    ...invoices.map((i) => ({ entity: "client_invoice", local_id: i.id, qbo_id: "csv", synced_at: now, error: null })),
  ];
  if (rows.length) {
    const { error } = await supabase.from("qbo_links").upsert(rows, { onConflict: "entity,local_id" });
    if (error) back(`qbo_error=${encodeURIComponent(error.message)}`, to);
  }
  back(`qbo_marked=${rows.length}`, to);
}
