// Costs recorded in QuickBooks (a card charge, a check, a bill typed in there, a credit,
// a journal entry), read into the job each one is tagged to. Read only: nothing here
// changes QuickBooks. It runs only when an owner presses the button or opens a page that
// shows these costs; we told Intuit there is no timed or nightly reading.
import "server-only";
import { SENT_NOTE, qboClient, qboConfig } from "./qbo";
import { must } from "./qbo-sync";
import { JOB_ACCOUNTS, categoryFor, currentName, tradeAccount } from "./qbo-trades";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;
type Ref = { value: string; name?: string };
type Detail = { AccountRef?: Ref; ItemRef?: Ref; CustomerRef?: Ref; PostingType?: "Debit" | "Credit"; Entity?: { Type?: string; EntityRef?: Ref } };
type Line = {
  Id?: string;
  Amount?: number;
  Description?: string;
  DetailType?: string;
  AccountBasedExpenseLineDetail?: Detail;
  ItemBasedExpenseLineDetail?: Detail;
  JournalEntryLineDetail?: Detail;
};
export type Txn = { Id: string; TxnDate?: string; DocNumber?: string; PrivateNote?: string; Credit?: boolean; EntityRef?: Ref; VendorRef?: Ref; Line?: Line[] };
export type Account = { Id: string; Name: string; AccountType: string; AccountSubType?: string };
export type Item = { Id: string; Name: string; ExpenseAccountRef?: Ref };
export type Books = { purchases: Txn[]; bills: Txn[]; credits: Txn[]; journals: Txn[]; accounts: Account[]; items: Item[] };
/** Approved bills here, which are job costs already. */
export type OurBill = { vendor: string; number: string | null; date: string; amounts: number[] };
export type QboCost = { key: string; date: string | null; vendor: string | null; number: string | null; description: string | null; account: string; amount: number; job: string | null; /** On an expense account: running the building, not building it. */ expense: boolean };

// Money that moved between a bank, a card, a loan or an owner isn't a cost.
const COST_TYPES = new Set(["Expense", "Other Expense", "Cost of Goods Sold", "Fixed Asset", "Other Current Asset", "Other Asset"]);
const NOT_COST = /undepositedfunds|depreciation|amortization|allowanceforbaddebts|retainage/i;
const EXPENSE = new Set(["Expense", "Other Expense"]);
/** Where a sold building's cost goes: "Cost of buildings sold", or QuickBooks' own "Cost of Goods Sold". */
const SOLD = /\bsold\b|cost of sales/i;
const ASSET = new Set(["Fixed Asset", "Other Current Asset", "Other Asset"]);
const cents = (n: number) => Math.round(n * 100) / 100;
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Moving a building's cost out of the job accounts when it's finished (to
 * Buildings) or sold (to cost of buildings sold), or undoing that. It isn't new
 * cost, and reading it would empty every trade on the job.
 */
function movesBuilding(t: Txn, account: Map<string, Account>): boolean {
  const lines = (t.Line ?? []).flatMap((l) => {
    const d = l.JournalEntryLineDetail;
    const a = account.get(d?.AccountRef?.value ?? "");
    return a ? [{ a, side: d?.PostingType }] : [];
  });
  if (lines.some(({ a }) => a.AccountSubType === "Buildings")) return true;
  // The other side must be an asset: a plain cost of goods sold entry is a real cost.
  return lines.some(
    ({ a, side }) => a.AccountType === "Cost of Goods Sold" && SOLD.test(a.Name) && lines.some((o) => o.side !== side && ASSET.has(o.a.AccountType)),
  );
}

/**
 * Every cost line in these books that isn't one of the bills Job Manager sent.
 * billAccount is the account in Settings. Only when that one is itself an expense
 * do the job accounts count as building cost on expense accounts too.
 */
export function costLines(books: Books, sentBillIds: Set<string>, ours: OurBill[], billAccount: string): QboCost[] {
  const account = new Map(books.accounts.map((a) => [a.Id, a]));
  const usesExpenses = books.accounts.some((a) => same(a.Name, billAccount) && EXPENSE.has(a.AccountType));
  const jobAccount = (name: string) => same(name, billAccount) || JOB_ACCOUNTS.some((j) => same(j, currentName(name)));
  const item = new Map(books.items.map((i) => [i.Id, i]));
  const out: QboCost[] = [];

  const add = (kind: string, t: Txn, vendor: string | null, sign: 1 | -1) => {
    for (const [n, l] of (t.Line ?? []).entries()) {
      const d = l.AccountBasedExpenseLineDetail ?? l.ItemBasedExpenseLineDetail ?? l.JournalEntryLineDetail;
      if (!d || !l.Amount) continue;
      const it = d.ItemRef ? item.get(d.ItemRef.value) : undefined;
      const acct = account.get(d.AccountRef?.value ?? it?.ExpenseAccountRef?.value ?? "");
      if (!acct) throw new Error("QuickBooks sent a cost with an account Job Manager couldn't look up. Nothing was changed. Try again.");
      if (!COST_TYPES.has(acct.AccountType) || NOT_COST.test(acct.AccountSubType ?? "")) continue;
      const customer = l.JournalEntryLineDetail ? (d.Entity?.Type === "Customer" ? d.Entity.EntityRef : undefined) : d.CustomerRef;
      out.push({
        key: `${kind}:${t.Id}:${l.Id ?? n}`,
        date: t.TxnDate ?? null,
        vendor,
        number: t.DocNumber ?? null,
        description: l.Description || t.PrivateNote || null,
        account: acct.Name,
        amount: cents(l.Amount * sign * (d.PostingType === "Credit" ? -1 : 1)),
        // "Client:Job" is the job under its client.
        job: customer?.name?.split(":").pop()?.trim() || null,
        expense: EXPENSE.has(acct.AccountType) && !(usesExpenses && jobAccount(acct.Name)),
      });
    }
  };

  for (const t of books.purchases) add("Purchase", t, t.EntityRef?.name ?? null, t.Credit ? -1 : 1);
  for (const t of books.bills) {
    if (sentBillIds.has(t.Id) || t.PrivateNote?.startsWith(SENT_NOTE)) continue;
    const total = cents((t.Line ?? []).reduce((s, l) => s + (l.Amount ?? 0), 0));
    // Typed in or imported by file there, but it's a sub invoice approved here.
    const isOurs = ours.some(
      (o) => same(o.vendor, t.VendorRef?.name) && o.amounts.includes(total) && (o.number && t.DocNumber ? same(o.number.slice(0, 21), t.DocNumber) : o.date === t.TxnDate),
    );
    if (!isOurs) add("Bill", t, t.VendorRef?.name ?? null, 1);
  }
  for (const t of books.credits) add("VendorCredit", t, t.VendorRef?.name ?? null, -1);
  for (const t of books.journals) {
    if (!movesBuilding(t, account)) add("JournalEntry", t, null, 1);
  }
  return out;
}

export type Job = { id: string; name: string; client_id?: string | null };
export type BudgetLine = { id: string; project_id: string; name: string };

/** Puts each cost on its job and budget line. project_id null = no job on it, or one we don't have. */
export function placeCosts(costs: QboCost[], jobs: Job[], lines: BudgetLine[]) {
  return costs.map((c) => {
    // QuickBooks names stop at 100 letters. Two jobs with one name: don't guess.
    const hits = c.job ? jobs.filter((j) => same(j.name.trim().slice(0, 100), c.job)) : [];
    const project_id = hits.length === 1 ? hits[0].id : null;
    const { job, expense, ...rest } = c;
    // A repair or a power bill after move-in: on the job, but not in what it cost to build.
    // A client's job is different: all of its costs are expenses.
    if (expense && !hits[0]?.client_id) {
      return { ...rest, project_id, budget_line_id: null, category: `After move-in: ${c.account}`, qbo_job: job };
    }
    const category = categoryFor(c.account);
    const mine = lines.filter((l) => l.project_id === project_id);
    const line = mine.find((l) => same(l.name, category)) ?? mine.find((l) => same(tradeAccount(l.name), currentName(c.account)));
    return { ...rest, project_id, budget_line_id: line?.id ?? null, category: line?.name ?? category, qbo_job: job };
  });
}

/** Reads QuickBooks since the start date and makes the costs here match. Null when it's not turned on. */
export async function pullCosts(supabase: DB): Promise<{ added: number; removed: number } | null> {
  if (qboConfig()?.sandbox) return null;
  const { data: st } = await supabase.rpc("qbo_status");
  const from = (st as { costs_from?: string | null } | null)?.costs_from;
  if (!from) return null;
  const qb = await qboClient(supabase);
  const since = `TxnDate >= '${from}'`;
  // Any failed read stops here, before anything is changed.
  const [purchases, bills, credits, journals, accounts, items] = await Promise.all([
    qb.queryAll<Txn>("Purchase", since),
    qb.queryAll<Txn>("Bill", since),
    qb.queryAll<Txn>("VendorCredit", since),
    qb.queryAll<Txn>("JournalEntry", since),
    qb.queryAll<Account>("Account", "Active IN (true, false)"),
    qb.queryAll<Item>("Item", "Active IN (true, false)"),
  ]);
  const [links, invoices, subs, jobs, lines] = await Promise.all([
    supabase.from("qbo_links").select("qbo_id").eq("entity", "sub_invoice"),
    supabase.from("sub_invoices").select("sub_id, invoice_no, invoice_date, amount, retainage_held").in("status", ["approved", "paid"]),
    supabase.from("subs").select("id, name"),
    supabase.from("projects").select("id, name, client_id"),
    supabase.from("budget_lines").select("id, project_id, name"),
  ]);
  const sent = new Set(must(links, "what was sent to QuickBooks").map((l) => l.qbo_id as string).filter(Boolean));
  const subName = new Map(must(subs, "subs").map((s) => [s.id as string, s.name as string]));
  const ours = must(invoices, "sub invoices").map((i) => ({
    vendor: subName.get(i.sub_id as string) ?? "",
    number: (i.invoice_no as string | null) ?? null,
    date: i.invoice_date as string,
    amounts: [Number(i.amount), cents(Number(i.amount) - Number(i.retainage_held ?? 0))],
  }));
  const rows = placeCosts(
    costLines({ purchases, bills, credits, journals, accounts, items }, sent, ours, qb.conn.expense_account),
    must(jobs, "jobs") as Job[],
    must(lines, "budget lines") as BudgetLine[],
  );
  const { data, error } = await supabase.rpc("apply_qbo_costs", { p_from: from, p_rows: rows });
  if (error) throw new Error(`Couldn't save the QuickBooks costs: ${error.message}`);
  return data as { added: number; removed: number };
}

/** Where a cost opens in QuickBooks. */
export function qboLink(key: string): string {
  const [kind, id] = key.split(":");
  const page = { Purchase: "expense", Bill: "bill", VendorCredit: "vendorcredit", JournalEntry: "journal" }[kind] ?? "expense";
  return `https://qbo.intuit.com/app/${page}?txnId=${encodeURIComponent(id)}`;
}
