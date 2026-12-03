"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { text } from "@/lib/form";
import { gatherBills, gatherInvoices, sendAllToQuickBooks } from "@/lib/qbo-sync";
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
    .update({ expense_account: text(fd, "expense_account") ?? "", income_item: text(fd, "income_item") ?? "" })
    .eq("id", true);
  back(error ? `qbo_error=${encodeURIComponent(error.message)}` : "qbo=saved");
}

export async function disconnectQbo() {
  await requireOwner();
  const supabase = await createClient();
  await supabase.from("qbo_connection").delete().eq("id", true);
  back("qbo=disconnected");
}

export async function sendToQuickBooks(fd?: FormData) {
  await requireOwner();
  const to = fd ? text(fd, "back") : null;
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
