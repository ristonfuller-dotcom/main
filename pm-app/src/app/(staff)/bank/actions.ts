"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { readFirstSheet } from "@/lib/importers/xlsx";
import { money, parseCsvStatement, parseOfxStatement, parseRegisterRows, parseStatementText, splitCsv, type ParsedStatement } from "@/lib/bank/parse";
import { autoLabel, autoMatch, type BankLine } from "@/lib/bank/match";
import { loadBookItems } from "@/lib/bank/book";

const toBank = (error?: string): never => {
  revalidatePath("/bank");
  redirect(`/bank${error ? `?error=${encodeURIComponent(error)}` : ""}`);
};
const toStatement = (id: string, error?: string, extra = ""): never => {
  revalidatePath(`/bank/${id}`);
  redirect(`/bank/${id}${error ? `?error=${encodeURIComponent(error)}` : extra}`);
};

export async function addAccount(fd: FormData) {
  await requireOwner();
  const name = text(fd, "name");
  if (!name) toBank("Give the account a name, like Construction checking.");
  const last4 = text(fd, "last4");
  if (last4 && !/^\d{4}$/.test(last4)) toBank("Last 4 should be four digits.");
  const supabase = await createClient();
  const { error } = await supabase.from("bank_accounts").insert({
    name,
    bank: text(fd, "bank") ?? "Northrim Bank",
    last4,
    opening_balance: text(fd, "opening_balance") ? money(text(fd, "opening_balance")) : null,
    opening_date: text(fd, "opening_date"),
  });
  toBank(error?.message);
}

async function readStatementFile(file: File): Promise<ParsedStatement> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const name = file.name.toLowerCase();
  const head = new TextDecoder().decode(buf.slice(0, 400));
  if (name.endsWith(".pdf") || head.startsWith("%PDF")) {
    const { pdfLines } = await import("@/lib/bank/pdf");
    return parseStatementText(await pdfLines(buf));
  }
  const textBody = new TextDecoder().decode(buf);
  if (/\.(qfx|ofx|qbo)$/.test(name) || /<OFX>|OFXHEADER/i.test(head)) return parseOfxStatement(textBody);
  if (name.endsWith(".csv") || name.endsWith(".txt")) return parseCsvStatement(textBody);
  throw new Error("Use the statement PDF, or a CSV or QFX download from online banking.");
}

/** Read a statement, save its lines, then label and match what it can. */
export async function uploadStatement(fd: FormData) {
  await requireOwner();
  const accountId = text(fd, "account_id");
  const file = fd.get("file");
  if (!accountId) toBank("Pick an account.");
  if (!(file instanceof File) || file.size === 0) toBank("Pick the statement file.");
  if ((file as File).size > 20 * 1024 * 1024) toBank("That file is over 20 MB.");
  let parsed: ParsedStatement;
  try {
    parsed = await readStatementFile(file as File);
  } catch (e) {
    toBank(`Couldn't read that file: ${(e as Error).message}`);
  }
  const p = parsed!;
  if (!p.lines.length) toBank(p.warnings[0] ?? "No transactions were found in that file.");
  const opening = text(fd, "opening") ? money(text(fd, "opening")) : p.opening;
  const closing = text(fd, "closing") ? money(text(fd, "closing")) : p.closing;
  const start = text(fd, "period_start") ?? p.periodStart;
  const end = text(fd, "period_end") ?? p.periodEnd;
  if (opening === null || closing === null) toBank("Couldn't read the opening and closing balance. Type them in the boxes and upload again.");
  if (!start || !end) toBank("Couldn't read the statement dates. Type them in and upload again.");

  const supabase = await createClient();
  const { data: acct } = await supabase.from("bank_accounts").select("id, last4").eq("id", accountId!).maybeSingle();
  if (!acct) toBank("Account not found.");
  if (acct!.last4 && p.accountLast4 && acct!.last4 !== p.accountLast4) {
    toBank(`That statement is for the account ending ${p.accountLast4}, not ${acct!.last4}. Pick the right account.`);
  }
  const { data: st, error } = await supabase
    .from("bank_statements")
    .insert({
      account_id: accountId,
      period_start: start,
      period_end: end,
      opening_balance: opening,
      closing_balance: closing,
      deposits_total: p.depositsTotal,
      withdrawals_total: p.withdrawalsTotal,
      source_file_name: (file as File).name.slice(0, 200),
    })
    .select("id")
    .single();
  if (error) toBank(error.code === "23505" ? "A statement ending on that date is already loaded for this account." : error.message);
  const statementId = (st as { id: string }).id;
  const { error: lineErr } = await supabase.from("bank_lines").insert(
    p.lines.map((l, i) => ({
      statement_id: statementId,
      line_date: l.date,
      description: l.description.slice(0, 500),
      amount: l.amount,
      check_no: l.checkNo,
      sort: i,
      label: autoLabel(l.description, l.amount),
      matched_how: autoLabel(l.description, l.amount) ? "auto" : null,
    })),
  );
  if (lineErr) {
    await supabase.from("bank_statements").delete().eq("id", statementId);
    toBank(lineErr.message);
  }
  await matchStatement(statementId);
  const warn = p.warnings.length ? `&note=${encodeURIComponent(p.warnings.join(" "))}` : "";
  toStatement(statementId, undefined, `?loaded=1${warn}`);
}

async function matchStatement(statementId: string): Promise<number> {
  const supabase = await createClient();
  const { data: rows } = await supabase.from("bank_lines").select("*").eq("statement_id", statementId);
  const lines: BankLine[] = ((rows ?? []) as Record<string, unknown>[]).map((r) => ({
    id: r.id as string, date: r.line_date as string, amount: Number(r.amount), description: r.description as string,
    checkNo: (r.check_no as string | null) ?? null, matchId: (r.match_id as string | null) ?? null, label: (r.label as string | null) ?? null,
  }));
  const { items, used } = await loadBookItems(supabase);
  const free = items.filter((i) => !used.has(i.kind + i.id));
  let n = 0;
  for (const m of autoMatch(lines, free)) {
    const { error } = await supabase.from("bank_lines").update({ match_kind: m.item.kind, match_id: m.item.id, matched_how: "auto" }).eq("id", m.lineId);
    if (!error) n++;
  }
  return n;
}

export async function runMatching(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const n = await matchStatement(id);
  toStatement(id, undefined, `?matched=${n}`);
}

export async function matchLine(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const pick = text(fd, "pick");
  if (!pick || !pick.includes(":")) toStatement(id, "Pick what this line is.");
  const [kind, itemId] = pick!.split(":");
  const supabase = await createClient();
  const { error } = await supabase
    .from("bank_lines")
    .update({ match_kind: kind, match_id: itemId, label: null, matched_how: text(fd, "how") === "accepted" ? "accepted" : "manual" })
    .eq("id", text(fd, "line_id")!);
  toStatement(id, error ? (error.code === "23505" ? "That record is already matched to another bank line." : error.message) : undefined);
}

export async function labelLine(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const label = text(fd, "label");
  if (!label) toStatement(id, "Pick a label.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("bank_lines")
    .update({ label, note: text(fd, "note"), match_kind: null, match_id: null, matched_how: "manual" })
    .eq("id", text(fd, "line_id")!);
  toStatement(id, error?.message);
}

export async function clearLine(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const supabase = await createClient();
  const { error } = await supabase
    .from("bank_lines")
    .update({ label: null, note: null, match_kind: null, match_id: null, matched_how: null })
    .eq("id", text(fd, "line_id")!);
  toStatement(id, error?.message);
}

export async function saveLine(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const lineId = text(fd, "line_id");
  const amount = money(text(fd, "amount"));
  const date = text(fd, "line_date");
  if (!amount || !date) toStatement(id, "A line needs a date and an amount (minus for money out).");
  const fields = { line_date: date, description: text(fd, "description") ?? "", amount, check_no: text(fd, "check_no") };
  const supabase = await createClient();
  const { error } = lineId
    ? await supabase.from("bank_lines").update(fields).eq("id", lineId)
    : await supabase.from("bank_lines").insert({ ...fields, statement_id: id, sort: 9999 });
  toStatement(id, error?.message);
}

export async function deleteLine(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const supabase = await createClient();
  const { error } = await supabase.from("bank_lines").delete().eq("id", text(fd, "line_id")!);
  toStatement(id, error?.message);
}

export async function saveStatement(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const opening = money(text(fd, "opening"));
  const closing = money(text(fd, "closing"));
  if (opening === null || closing === null) toStatement(id, "Type the opening and closing balance.");
  const supabase = await createClient();
  const { error } = await supabase
    .from("bank_statements")
    .update({
      period_start: text(fd, "period_start"),
      period_end: text(fd, "period_end"),
      opening_balance: opening,
      closing_balance: closing,
      deposits_total: text(fd, "deposits_total") ? money(text(fd, "deposits_total")) : null,
      withdrawals_total: text(fd, "withdrawals_total") ? money(text(fd, "withdrawals_total")) : null,
    })
    .eq("id", id);
  toStatement(id, error?.message);
}

export async function reconcile(fd: FormData) {
  const me = await requireOwner();
  const id = text(fd, "statement_id")!;
  const supabase = await createClient();
  const { error } = await supabase.rpc("reconcile_bank_statement", { p_id: id, p_name: me.full_name || me.email });
  toStatement(id, error?.message, error ? "" : "?done=1");
}

export async function reopen(fd: FormData) {
  await requireOwner();
  const id = text(fd, "statement_id")!;
  const supabase = await createClient();
  const { data: later } = await supabase.from("bank_statements").select("id, period_end, account_id").eq("id", id).maybeSingle();
  if (later) {
    const { data: after } = await supabase
      .from("bank_statements")
      .select("id")
      .eq("account_id", later.account_id as string)
      .gte("period_end", later.period_end as string)
      .eq("status", "reconciled")
      .neq("id", id)
      .limit(1);
    if (after?.length) toStatement(id, "A later month is reconciled. Reopen that one first.");
  }
  const { error } = await supabase.from("bank_statements").update({ status: "open", reconciled_at: null, reconciled_by_name: null }).eq("id", id);
  toStatement(id, error?.message);
}

export async function deleteStatement(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { error } = await supabase.from("bank_statements").delete().eq("id", text(fd, "statement_id")!);
  toBank(error?.message);
}

/** A Yardi bank register export (xlsx or CSV), as an extra source to match against. */
export async function importRegister(fd: FormData) {
  await requireOwner();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) toBank("Pick the Yardi export.");
  const f = file as File;
  let rows: unknown[][];
  if (/\.xlsx$/i.test(f.name)) rows = await readFirstSheet(await f.arrayBuffer());
  else if (/\.csv$/i.test(f.name)) rows = splitCsv(await f.text());
  else toBank("Save the Yardi register as .xlsx or .csv.");
  const { entries, warning } = parseRegisterRows(rows!);
  if (!entries.length) toBank(warning ?? "Nothing to import.");
  const supabase = await createClient();
  const batch = randomUUID();
  const { error } = await supabase.from("bank_book_entries").insert(
    entries.map((e) => ({
      account_id: text(fd, "account_id"),
      source: "yardi",
      entry_date: e.date,
      payee: e.payee,
      description: e.description,
      check_no: e.checkNo,
      amount: e.amount,
      either_way: e.eitherWay,
      import_batch: batch,
    })),
  );
  toBank(error ? error.message : undefined);
}

export async function deleteRegisterBatch(fd: FormData) {
  await requireOwner();
  const supabase = await createClient();
  const { error } = await supabase.from("bank_book_entries").delete().eq("import_batch", text(fd, "batch")!);
  toBank(error?.message);
}

