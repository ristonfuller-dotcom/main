// The mismatch alarm: compares each sub bill here with its copy in QuickBooks and lists
// what doesn't agree. Read only: nothing here changes QuickBooks. It runs only when an
// owner opens Bills or Today, or presses a button; we told Intuit there is no timed reading.
import "server-only";
import { money } from "./format";
import { SENT_NOTE, qboClient, qboConfig } from "./qbo";
import { must } from "./qbo-sync";
import type { createClient } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;
type Ref = { value: string; name?: string };
type Detail = { CustomerRef?: Ref };
export type BookBill = {
  Id: string;
  TotalAmt?: number;
  Balance?: number;
  TxnDate?: string;
  DocNumber?: string;
  PrivateNote?: string;
  VendorRef?: Ref;
  Line?: { Amount?: number; AccountBasedExpenseLineDetail?: Detail; ItemBasedExpenseLineDetail?: Detail }[];
};
export type OurBill = {
  id: string;
  sub: string;
  job: string;
  number: string | null;
  date: string;
  /** What goes to QuickBooks: the invoice less retainage held. */
  amount: number;
  status: string;
  /** Its bill in QuickBooks; null = never sent. */
  qboId: string | null;
  /** Its payment bounced or was returned, and it hasn't been marked paid again since. */
  cameBack?: boolean;
  /** Why the last try to send it failed. */
  sendError: string | null;
};
export type Mismatch = {
  key: string;
  local_id: string | null;
  qbo_id: string | null;
  /** fix = by hand; link = it's in QuickBooks but not tied to ours; paid = paid there, not marked here. */
  kind: "fix" | "link" | "paid";
  title: string;
  problem: string;
  fix: string;
};
export type Compare = {
  ours: OurBill[];
  /** Links to bills that aren't in Job Manager anymore. */
  orphans: { id: string; qboId: string }[];
  theirs: BookBill[];
  /** Lowercase name to QuickBooks id. A name that isn't there was renamed, which isn't a mismatch. */
  vendorIds: Map<string, string>;
  jobIds: Map<string, string>;
  autoSend: boolean;
};

const cents = (n: unknown) => Math.round(Number(n ?? 0) * 100) / 100;
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const nameKey = (s: string) => norm(s.trim().slice(0, 100));
const isLive = (s: string) => s === "approved" || s === "paid";
const billName = (vendor: string, number: string | null | undefined, job?: string) =>
  `${vendor}${number ? ` #${number.replace(/^#/, "")}` : ""}${job ? ` · ${job}` : ""}`;

/** What doesn't agree, at most one row per bill plus one for each extra copy. */
export function findMismatches({ ours, orphans, theirs, vendorIds, jobIds, autoSend }: Compare): Mismatch[] {
  const byId = new Map(theirs.map((b) => [b.Id, b]));
  // A voided bill stays in QuickBooks at $0.
  const alive = (b: BookBill | undefined) => (b && cents(b.TotalAmt) !== 0 ? b : undefined);
  const taken = new Set([...ours.map((o) => o.qboId), ...orphans.map((o) => o.qboId)].filter(Boolean) as string[]);
  const out: Mismatch[] = [];
  const add = (kind: Mismatch["kind"], local_id: string | null, qbo_id: string | null, title: string, problem: string, fix: string) =>
    out.push({ key: `${local_id ?? ""}:${qbo_id ?? ""}:${problem}`, kind, local_id, qbo_id, title, problem, fix });

  /** The same bill, by sub, amount and bill number (or date when either has no number). */
  const copies = (o: OurBill) =>
    theirs.filter(
      (b) =>
        !taken.has(b.Id) &&
        alive(b) &&
        cents(b.TotalAmt) === o.amount &&
        (norm(b.VendorRef?.name) === nameKey(o.sub) || (!!b.VendorRef && b.VendorRef.value === vendorIds.get(nameKey(o.sub)))) &&
        (o.number && b.DocNumber ? norm(o.number.slice(0, 21)) === norm(b.DocNumber) : b.TxnDate === o.date),
    );

  // First the bills we know in QuickBooks, so an extra copy isn't mistaken for another bill of ours.
  for (const o of [...ours].sort((a, b) => Number(!!b.qboId) - Number(!!a.qboId))) {
    const title = billName(o.sub, o.number, o.job);
    const b = o.qboId ? alive(byId.get(o.qboId)) : undefined;

    if (!isLive(o.status)) {
      if (b) add("fix", o.id, b.Id, title, "Not approved here, but still a bill in QuickBooks.", "Delete it in QuickBooks so it doesn't get paid.");
      continue;
    }

    if (!b) {
      const copy = copies(o)[0];
      if (copy) {
        taken.add(copy.Id);
        add(
          "link", o.id, copy.Id, title,
          `QuickBooks has a bill for ${money(o.amount)} that looks like this one, but the two aren't linked.`,
          copy.PrivateNote?.startsWith(SENT_NOTE) || o.qboId ? "Same bill? Link them." : "Same bill? Link them. Sending this one would make a second bill.",
        );
      } else if (o.qboId) {
        add(
          "fix", o.id, null, title,
          `${o.status === "paid" ? "Paid" : "Approved"} here for ${money(o.amount)}, but the bill was deleted or voided in QuickBooks.`,
          "Enter it again in QuickBooks with the same sub, bill number and amount, then check again to link it.",
        );
      } else if (o.sendError) {
        add("fix", o.id, null, title, `Didn't reach QuickBooks. ${o.sendError}`, "Fix that, then press Send to QuickBooks below.");
      } else if (o.status === "paid") {
        add("fix", o.id, null, title, `Marked paid here for ${money(o.amount)}, but the bill never went to QuickBooks.`, "Press Send to QuickBooks below, then record the payment there.");
      } else if (autoSend) {
        add("fix", o.id, null, title, "Approved here, but it isn't in QuickBooks.", "Press Send to QuickBooks below.");
      }
      continue;
    }

    const total = cents(b.TotalAmt);
    const owed = cents(b.Balance);
    const problems: string[] = [];
    const fixes: string[] = [];
    if (total !== o.amount) {
      problems.push(`${money(o.amount)} here, ${money(total)} in QuickBooks.`);
      fixes.push("Correct whichever amount is wrong.");
    }
    const vendor = vendorIds.get(nameKey(o.sub));
    if (vendor && b.VendorRef && b.VendorRef.value !== vendor) {
      problems.push(`QuickBooks has it under ${b.VendorRef.name ?? "a different vendor"}.`);
      fixes.push("Change the vendor on the bill in QuickBooks.");
    }
    const tags = (b.Line ?? []).flatMap((l) => {
      const d = l.AccountBasedExpenseLineDetail ?? l.ItemBasedExpenseLineDetail;
      return d && cents(l.Amount) !== 0 ? [d.CustomerRef ?? null] : [];
    });
    const job = jobIds.get(nameKey(o.job));
    const wrong = job ? tags.find((t) => t && t.value !== job) : undefined;
    if (tags.includes(null)) {
      problems.push("Not all of it is tagged to a job in QuickBooks.");
      fixes.push(`Pick ${o.job} as the customer on the bill.`);
    } else if (wrong) {
      problems.push(`QuickBooks has it on ${wrong.name?.split(":").pop() ?? "a different job"}.`);
      fixes.push(`Pick ${o.job} as the customer on the bill.`);
    }
    let kind: Mismatch["kind"] = "fix";
    if (o.status === "paid" && owed > 0) {
      problems.push(`Marked paid here, but QuickBooks still shows ${money(owed)} owed.`);
      fixes.push("Record the payment in QuickBooks.");
    } else if (o.status === "approved" && owed <= 0) {
      problems.push(o.cameBack ? "Its payment came back, but QuickBooks shows it paid." : "Paid in QuickBooks, but not marked paid here.");
      // Bringing it in marks the whole amount here paid, so a different amount gets sorted out first.
      if (total === o.amount) {
        kind = "paid";
        fixes.push(o.cameBack ? "Void the payment that came back in QuickBooks. If you already paid it again, bring in the new payment." : "Bring in the payment.");
      } else fixes.push("Then bring in the payment.");
    } else if (o.status === "approved" && owed < total) {
      problems.push(`QuickBooks shows ${money(cents(total - owed))} of ${money(total)} already paid.`);
      fixes.push(`Only ${money(owed)} is left to pay. It gets marked paid here once it's paid in full.`);
    }
    if (problems.length) add(kind, o.id, b.Id, title, problems.join(" "), fixes.join(" "));

    for (const extra of copies(o)) {
      // Two bills of ours can look alike. A copy of one that wasn't sent belongs to that one.
      const unsent = ours.some((x) => x.id !== o.id && !x.qboId && isLive(x.status) && nameKey(x.sub) === nameKey(o.sub) && x.amount === o.amount && norm(x.number) === norm(o.number) && (o.number || x.date === o.date));
      if (unsent) continue;
      taken.add(extra.Id);
      add("fix", o.id, extra.Id, title, `QuickBooks has this ${money(o.amount)} bill twice.`, "Delete the extra one in QuickBooks so it isn't paid twice.");
    }
  }

  for (const o of orphans) {
    const b = alive(byId.get(o.qboId));
    if (b) add("fix", o.id, b.Id, billName(b.VendorRef?.name ?? "A bill", b.DocNumber), `Deleted here, but QuickBooks still has it for ${money(cents(b.TotalAmt))}.`, "Delete it in QuickBooks too, if it isn't real.");
  }
  return out;
}

/** Compares and saves the list. Returns how many don't agree, or null when there's nothing connected to compare with. */
export async function checkMismatches(supabase: DB): Promise<number | null> {
  if (!qboConfig() || qboConfig()?.sandbox) return null;
  const { data: status, error } = await supabase.rpc("qbo_status");
  if (error) throw new Error(`Couldn't read the QuickBooks settings: ${error.message}`);
  const st = status as { connected?: boolean; job_ids?: string[]; auto_send_bills?: boolean } | null;
  if (!st?.connected) return null;
  const picked = new Set(st.job_ids ?? []);

  const [invRes, subRes, jobRes, linkRes] = await Promise.all([
    supabase.from("sub_invoices").select("id, sub_id, project_id, invoice_no, invoice_date, amount, retainage_held, status, payment_returned_at"),
    supabase.from("subs").select("id, name"),
    supabase.from("projects").select("id, name"),
    supabase.from("qbo_links").select("local_id, qbo_id, error").eq("entity", "sub_invoice"),
  ]);
  // Any failed read stops here, so the last list stays instead of a wrong one.
  const invoices = must(invRes, "sub invoices");
  const subName = new Map(must(subRes, "subs").map((s) => [s.id as string, s.name as string]));
  const jobName = new Map(must(jobRes, "jobs").map((p) => [p.id as string, p.name as string]));
  const links = new Map(must(linkRes, "what was sent to QuickBooks").map((l) => [l.local_id as string, l as { qbo_id: string | null; error: string | null }]));

  const ours: OurBill[] = invoices
    // A job that isn't picked keeps its books somewhere else. "csv" bills were typed in by hand, with no id to look up.
    .filter((i) => picked.has(i.project_id as string) && links.get(i.id as string)?.qbo_id !== "csv")
    .map((i) => {
      const link = links.get(i.id as string);
      return {
        id: i.id as string,
        sub: subName.get(i.sub_id as string) ?? "Unknown sub",
        job: jobName.get(i.project_id as string) ?? "Unknown job",
        number: (i.invoice_no as string | null) || null,
        date: i.invoice_date as string,
        amount: cents(Number(i.amount) - Number(i.retainage_held ?? 0)),
        status: i.status as string,
        qboId: link?.qbo_id ?? null,
        cameBack: i.status === "approved" && !!i.payment_returned_at,
        sendError: link?.error ?? null,
      };
    })
    // A bill for $0 (all of it held as retainage) has nothing to pay or compare.
    .filter((o) => (isLive(o.status) ? o.amount !== 0 : o.qboId));
  const known = new Set(invoices.map((i) => i.id as string));
  const orphans = [...links].filter(([id, l]) => !known.has(id) && l.qbo_id && l.qbo_id !== "csv").map(([id, l]) => ({ id, qboId: l.qbo_id! }));

  let found: Mismatch[] = [];
  if (ours.length || orphans.length) {
    const qb = await qboClient(supabase);
    const live = ours.filter((o) => isLive(o.status));
    // Bills typed in there can be dated a little before ours.
    const first = live.map((o) => o.date).sort()[0];
    const since = first && new Date(Date.parse(`${first}T12:00:00Z`) - 31 * 86400000).toISOString().slice(0, 10);
    const ids = [...ours.map((o) => o.qboId), ...orphans.map((o) => o.qboId)].filter(Boolean) as string[];
    const [linked, recent, vendorIds, jobIds] = await Promise.all([
      qb.byIds<BookBill>("Bill", ids),
      since ? qb.queryAll<BookBill>("Bill", `TxnDate >= '${since}'`) : Promise.resolve([]),
      qb.idsByName("Vendor", live.map((o) => o.sub)),
      qb.idsByName("Customer", live.map((o) => o.job)),
    ]);
    const theirs = [...new Map([...linked, ...recent].map((b) => [b.Id, b])).values()];
    found = findMismatches({ ours, orphans, theirs, vendorIds, jobIds, autoSend: !!st.auto_send_bills });
  }
  const saved = await supabase.rpc("apply_qbo_mismatches", { p_rows: found });
  if (saved.error) throw new Error(`Couldn't save the QuickBooks comparison: ${saved.error.message}`);
  return found.length;
}
