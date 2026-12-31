"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner, requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { gatherBills, gatherInvoices, pullPaymentsFromQuickBooks, sendAllToQuickBooks } from "@/lib/qbo-sync";
import { addTradeAccounts, checkConnection, qboClient, qboConfig, removeConnection } from "@/lib/qbo";
import { pullCosts } from "@/lib/qbo-costs";
import { checkMismatches } from "@/lib/qbo-mismatch";
import { clearQboNote, leaveQboNote } from "@/lib/qbo-note";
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
  await clearQboNote();
  const supabase = await createClient();
  const { error } = await supabase
    .from("qbo_connection")
    .update({ costs_from: text(fd, "costs_from"), expense_account: text(fd, "expense_account") ?? "", income_item: text(fd, "income_item") ?? "", auto_send_bills: fd.get("auto_send_bills") === "on", use_locations: fd.get("use_locations") === "on", job_ids: fd.getAll("job_ids").map(String), bills_checked_at: null })
    .eq("id", true);
  if (error) await leaveQboNote({ error: error.message });
  back(error ? "qbo=problem" : "qbo=saved");
}

export async function disconnectQbo() {
  await requireOwner();
  await clearQboNote();
  const supabase = await createClient();
  let q: string;
  try {
    q = (await removeConnection(supabase)).revoked ? "qbo=disconnected" : "qbo=disconnected-here";
  } catch (e) {
    await leaveQboNote({ error: (e as Error).message });
    q = "qbo=problem";
  }
  back(q);
}

/** Reads the company name and checks the two names below exist. Writes nothing in QuickBooks. */
export async function checkQbo() {
  await requireOwner();
  await clearQboNote();
  const supabase = await createClient();
  let q: string;
  try {
    const r = await checkConnection(supabase);
    await leaveQboNote({ company: r.company, missing: r.missing.join(" and ") });
    q = `qbo=checked${r.tradesMissing ? `&qbo_trades_missing=${r.tradesMissing}` : ""}`;
  } catch (e) {
    await leaveQboNote({ error: (e as Error).message });
    q = "qbo=problem";
  }
  back(q);
}

/** Adds the job cost accounts in QuickBooks. Only makes the ones that aren't there. */
export async function setUpTradeAccounts() {
  await requireOwner();
  await clearQboNote();
  const supabase = await createClient();
  let q: string;
  try {
    const r = await addTradeAccounts(supabase);
    if (r.wrongType.length) {
      await leaveQboNote({ error: `Already in QuickBooks as a different type of account, so bills can't use them yet: ${r.wrongType.join(", ")}. Fix the type or rename them there.` });
    }
    q = `qbo_trades_made=${r.made}&qbo_trades_renamed=${r.renamed}`;
  } catch (e) {
    await leaveQboNote({ error: (e as Error).message });
    q = "qbo=problem";
  }
  back(q);
}

export async function sendToQuickBooks(fd?: FormData) {
  await requireOwner();
  await clearQboNote();
  const to = fd ? text(fd, "back") : null;
  // Sending to a practice company would mark real bills as sent, and they'd never reach the real books.
  if (qboConfig()?.sandbox) {
    await leaveQboNote({ error: "This is a practice QuickBooks company, so nothing was sent." });
    back("qbo=problem", to);
  }
  const supabase = await createClient();
  let q: string;
  try {
    const r = await sendAllToQuickBooks(supabase);
    q = `qbo_sent=${r.bills},${r.invoices},${r.paidBills},${r.paidInvoices}`;
    if (r.errors.length) await leaveQboNote({ error: r.errors.slice(0, 3).join(" · ") });
    // What's sent is sent. If comparing fails, the next visit to Bills tries again and says so.
    await checkMismatches(supabase).catch(() => console.error("[qbo] comparing bills failed"));
  } catch (e) {
    await leaveQboNote({ error: (e as Error).message });
    q = "qbo=problem";
  }
  back(q, to);
}

/** Reads costs recorded in QuickBooks into the jobs here. Changes nothing in QuickBooks. */
export async function readQuickBooksCosts() {
  await requireOwner();
  await clearQboNote();
  let q = "qbo=problem";
  try {
    const r = await pullCosts(await createClient());
    if (r) q = `added=${r.added}&removed=${r.removed}`;
    else await leaveQboNote({ error: "Pick the first day to bring in costs from, in Settings, QuickBooks Online." });
  } catch (e) {
    await leaveQboNote({ error: (e as Error).message });
  }
  revalidatePath("/", "layout");
  redirect(`/quickbooks-costs?${q}`);
}

/** The same, when an owner opens a page that shows these costs. Quiet: true if something changed. */
export async function freshenQuickBooksCosts(): Promise<boolean> {
  await requireOwner();
  try {
    const r = await pullCosts(await createClient());
    if (!r?.added && !r?.removed) return false;
    revalidatePath("/", "layout");
    return true;
  } catch {
    // The button on the QuickBooks costs page shows what's wrong. No QuickBooks data in the log.
    console.error("[qbo] reading costs failed");
    return false;
  }
}

/** Compares our bills with QuickBooks when an owner opens Bills or Today. Returns what went wrong, if anything. */
export async function compareOnOpen(): Promise<{ error?: string }> {
  await requireOwner();
  try {
    await checkMismatches(await createClient());
  } catch (e) {
    return { error: (e as Error).message };
  }
  return {};
}

/** Does one thing about the mismatches, compares again, and goes back to the list. Writes nothing in QuickBooks. */
async function thenCompare(act: (supabase: Awaited<ReturnType<typeof createClient>>) => Promise<string>): Promise<never> {
  await requireOwner();
  await clearQboNote();
  let ok = "";
  try {
    const supabase = await createClient();
    ok = await act(supabase);
    await checkMismatches(supabase);
    const { count } = await supabase.from("qbo_mismatches").select("key", { count: "exact", head: true }).eq("hidden", false);
    ok = [ok, count === 0 ? "Every bill matches QuickBooks." : ""].filter(Boolean).join(" ");
  } catch (e) {
    await leaveQboNote({ error: (e as Error).message });
  }
  revalidatePath("/bills");
  redirect(`/bills${ok ? `?ok=${encodeURIComponent(ok)}` : ""}`);
}

export async function checkMismatchesNow() {
  await thenCompare(async () => "");
}

/** Marks the bills paid in QuickBooks as paid here, without sending anything there. */
export async function bringInPayments() {
  await thenCompare(async (supabase) => {
    if (qboConfig()?.sandbox) throw new Error("This is a practice QuickBooks company, so no payments were brought in.");
    const r = await pullPaymentsFromQuickBooks(supabase, await qboClient(supabase));
    if (r.errors.length) throw new Error(r.errors.slice(0, 2).join(" · "));
    return `${r.bills} bill${r.bills === 1 ? "" : "s"} marked paid here.`;
  });
}

/** The bill found in QuickBooks is this one: remember that here, so it's never sent again. */
export async function linkMismatch(fd: FormData) {
  await thenCompare(async (supabase) => {
    // Which two bills comes from the saved list, not from the page.
    const { data: m } = await supabase.from("qbo_mismatches").select("local_id, qbo_id").eq("key", text(fd, "key") ?? "").eq("kind", "link").maybeSingle();
    if (!m) return "That one is already sorted out.";
    const { error } = await supabase
      .from("qbo_links")
      .upsert({ entity: "sub_invoice", local_id: m.local_id, qbo_id: m.qbo_id, synced_at: new Date().toISOString(), error: null }, { onConflict: "entity,local_id" });
    if (error) throw new Error(error.message);
    return "Linked.";
  });
}

/** The owner says a difference is fine. With no key: show all of those again. */
export async function hideMismatch(fd: FormData) {
  await requireOwner();
  await clearQboNote();
  const key = text(fd, "key");
  const q = (await createClient()).from("qbo_mismatches").update({ hidden: !!key });
  const { error } = await (key ? q.eq("key", key) : q.eq("hidden", true));
  if (error) await leaveQboNote({ error: error.message });
  revalidatePath("/bills");
  redirect("/bills");
}

/** Office costs and the like: stop asking which job this one belongs to, or ask again. */
export async function setNotJobCost(fd: FormData) {
  await requireStaff();
  await clearQboNote();
  const { error } = await (await createClient())
    .from("qbo_loose_costs")
    .update({ not_job_cost: fd.get("undo") !== "1" })
    .eq("qbo_key", text(fd, "key") ?? "");
  if (error) await leaveQboNote({ error: error.message });
  revalidatePath("/quickbooks-costs");
  redirect(`/quickbooks-costs${error ? "?qbo=problem" : ""}`);
}

/** After importing the CSV into QuickBooks by hand: remember those as sent. */
export async function markExportedAsSent(fd?: FormData) {
  await requireOwner();
  await clearQboNote();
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
    if (error) {
      await leaveQboNote({ error: error.message });
      back("qbo=problem", to);
    }
  }
  back(`qbo_marked=${rows.length}`, to);
}
