// Reads bank statements into lines. Pure text functions (easy to test); the
// PDF text itself comes from pdf.ts. Money in is positive, money out negative.

export type ParsedLine = { date: string; description: string; amount: number; checkNo: string | null };
export type ParsedStatement = {
  lines: ParsedLine[];
  periodStart: string | null;
  periodEnd: string | null;
  opening: number | null;
  closing: number | null;
  depositsTotal: number | null;
  withdrawalsTotal: number | null;
  accountLast4: string | null;
  /** Things the reader wasn't sure about, shown on the review page. */
  warnings: string[];
};

const cents = (n: number) => Math.round(n * 100);
export const round2 = (n: number) => cents(n) / 100;

/** "$1,234.56", "(1,234.56)", "1,234.56-", "-1234.56" -> number, or null. */
export function money(s: string | null | undefined): number | null {
  if (s === null || s === undefined) return null;
  let t = String(s).trim();
  if (!t) return null;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (t.endsWith("-")) { neg = true; t = t.slice(0, -1); }
  if (/\bCR$/i.test(t)) t = t.replace(/\s*CR$/i, "");
  if (/\bDR$/i.test(t)) { neg = true; t = t.replace(/\s*DR$/i, ""); }
  t = t.replace(/[$,\s]/g, "");
  if (t.startsWith("-")) { neg = !neg; t = t.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const v = round2(Number(t));
  return neg ? -v : v;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "12/03/2026", "12/3/26", "2026-12-03", "20261203" -> "2026-12-03". */
export function isoDate(s: string | null | undefined, fallbackYear?: number): string | null {
  if (!s) return null;
  const t = String(s).trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = t.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/);
  if (m) {
    let y = m[3] ? +m[3] : fallbackYear;
    if (!y) return null;
    if (y < 100) y += 2000;
    const mo = +m[1], d = +m[2];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  return null;
}

function emptyStatement(): ParsedStatement {
  return { lines: [], periodStart: null, periodEnd: null, opening: null, closing: null, depositsTotal: null, withdrawalsTotal: null, accountLast4: null, warnings: [] };
}

// ---------------------------------------------------------------------------
// CSV (online banking download)
// ---------------------------------------------------------------------------

export function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/** Find the header row and the columns we need in a table of cells. */
export function findColumns(rows: string[][], wants: Record<string, RegExp>, required: string[]) {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const cols: Record<string, number> = {};
    rows[r].forEach((c, i) => {
      const h = String(c ?? "").trim().toLowerCase();
      for (const [k, re] of Object.entries(wants)) if (cols[k] === undefined && re.test(h)) { cols[k] = i; break; }
    });
    if (required.every((k) => cols[k] !== undefined)) return { header: r, cols };
  }
  return null;
}

export function parseCsvStatement(text: string): ParsedStatement {
  const out = emptyStatement();
  const rows = splitCsv(text.replace(/^﻿/, ""));
  const found = findColumns(
    rows,
    {
      date: /^(posting |post |transaction |trans )?date$|^posted$/,
      debit: /^(debit|withdrawal|withdrawals|amount debit|debits|money out)/,
      credit: /^(credit|deposit|deposits|amount credit|credits|money in)/,
      amount: /^(amount|transaction amount)$/,
      check: /^(check|check ?(no|number|#)|chk|serial)/,
      desc: /^(description|memo|payee|details|transaction description|name)/,
      balance: /^(balance|running balance|ledger balance)/,
      type: /^(type|debit\/credit|cr\/dr|transaction type)$/,
    },
    ["date"],
  );
  if (!found || (found.cols.amount === undefined && found.cols.debit === undefined && found.cols.credit === undefined)) {
    out.warnings.push("Couldn't find Date and Amount columns in this file.");
    return out;
  }
  const c = found.cols;
  const withBal: { line: ParsedLine; balance: number | null }[] = [];
  for (const r of rows.slice(found.header + 1)) {
    const date = isoDate(r[c.date]);
    if (!date) continue;
    let amount: number | null = null;
    if (c.amount !== undefined) {
      amount = money(r[c.amount]);
      const type = c.type !== undefined ? String(r[c.type] ?? "").toLowerCase() : "";
      if (amount !== null && /debit|dr|withdraw/.test(type) && amount > 0) amount = -amount;
    } else {
      const d = money(r[c.debit!]);
      const cr = money(r[c.credit!]);
      if (d) amount = -Math.abs(d);
      else if (cr) amount = Math.abs(cr);
    }
    if (!amount) continue;
    const desc = c.desc !== undefined ? String(r[c.desc] ?? "").trim() : "";
    const chk = c.check !== undefined ? String(r[c.check] ?? "").trim().replace(/^0+/, "") || null : null;
    withBal.push({ line: { date, description: desc, amount, checkNo: chk }, balance: c.balance !== undefined ? money(r[c.balance]) : null });
  }
  // Downloads are often newest first; put them in date order.
  const newestFirst = withBal.length > 1 && withBal[0].line.date > withBal[withBal.length - 1].line.date;
  const ordered = newestFirst ? [...withBal].reverse() : withBal;
  out.lines = ordered.map((x) => x.line);
  if (ordered.length) {
    out.periodStart = ordered[0].line.date;
    out.periodEnd = ordered[ordered.length - 1].line.date;
    const first = ordered[0], last = ordered[ordered.length - 1];
    if (first.balance !== null && last.balance !== null) {
      out.opening = round2(first.balance - first.line.amount);
      out.closing = last.balance;
    }
  }
  if (out.opening === null) out.warnings.push("This file has no running balance. Type the opening and closing balance from the statement.");
  return out;
}

// ---------------------------------------------------------------------------
// OFX / QFX (Quicken / Money download)
// ---------------------------------------------------------------------------

export function parseOfxStatement(text: string): ParsedStatement {
  const out = emptyStatement();
  const tag = (block: string, name: string) => block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, "i"))?.[1]?.trim() ?? null;
  for (const m of text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)) {
    const b = m[1];
    const date = isoDate(tag(b, "DTPOSTED"));
    const amount = money(tag(b, "TRNAMT"));
    if (!date || !amount) continue;
    const name = tag(b, "NAME") ?? "";
    const memo = tag(b, "MEMO") ?? "";
    out.lines.push({
      date,
      amount,
      description: [name, memo && memo !== name ? memo : ""].filter(Boolean).join(" ").trim(),
      checkNo: tag(b, "CHECKNUM")?.replace(/^0+/, "") || null,
    });
  }
  out.lines.sort((a, b) => a.date.localeCompare(b.date));
  out.periodStart = isoDate(tag(text, "DTSTART")) ?? out.lines[0]?.date ?? null;
  out.periodEnd = isoDate(tag(text, "DTEND")) ?? out.lines.at(-1)?.date ?? null;
  const ledger = text.match(/<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|$)/i)?.[1];
  if (ledger) out.closing = money(tag(ledger, "BALAMT"));
  if (out.closing !== null) {
    out.opening = round2(out.closing - out.lines.reduce((s, l) => s + l.amount, 0));
    out.warnings.push("Download files only carry the ending balance, so the opening balance was worked out. Check it against the statement.");
  }
  const acct = tag(text, "ACCTID");
  if (acct) out.accountLast4 = acct.slice(-4);
  return out;
}

// ---------------------------------------------------------------------------
// PDF statement text, one string per printed line (see pdf.ts)
// ---------------------------------------------------------------------------

const AMT = String.raw`\(?-?\$?\d{1,3}(?:,\d{3})*\.\d{2}\)?-?`;
const DATE = String.raw`\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?`;
const lastAmount = (s: string) => {
  const all = [...s.matchAll(new RegExp(AMT, "g"))];
  return all.length ? money(all[all.length - 1][0]) : null;
};

type Section = "in" | "out" | "checks" | "skip" | null;
function sectionOf(line: string): Section | undefined {
  const t = line.toLowerCase().replace(/[^a-z &/]/g, " ").replace(/\s+/g, " ").trim();
  if (t.length > 60) return undefined;
  if (/^(daily|ending daily|daily ledger) balance|^balance summary|^daily balances?/.test(t)) return "skip";
  if (/^(checks? paid|checks?( cleared)?|checks and substitute checks|checks?\/?drafts?)( continued)?$/.test(t)) return "checks";
  if (/^(deposits?|credits?|other credits|deposits ?(and|&|\/) ?(other )?(additions|credits)|electronic credits|additions|deposits\/credits)( continued)?$/.test(t)) return "in";
  if (/^(withdrawals?|debits?|other debits|withdrawals ?(and|&|\/) ?(other )?(subtractions|debits)|electronic debits|subtractions|atm ?(and|&|\/) ?debit card.*|card transactions|withdrawals\/debits|other withdrawals|fees)( continued)?$/.test(t)) return "out";
  return undefined;
}

export function parseStatementText(rawLines: string[]): ParsedStatement {
  const out = emptyStatement();
  const lines = rawLines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const all = lines.join("\n");

  // Period and year
  const per = all.match(new RegExp(`(${DATE})\\s*(?:-|–|through|thru|to)\\s*(${DATE})`, "i"));
  if (per) {
    out.periodStart = isoDate(per[1]);
    out.periodEnd = isoDate(per[2]);
  }
  if (!out.periodEnd) {
    const sd = all.match(new RegExp(`statement (?:date|ending|period ending)[:\\s]*(${DATE})`, "i"));
    out.periodEnd = isoDate(sd?.[1]);
  }
  const endYear = out.periodEnd ? +out.periodEnd.slice(0, 4) : new Date().getFullYear();
  const endMonth = out.periodEnd ? +out.periodEnd.slice(5, 7) : 12;
  const dateOf = (s: string) => {
    const full = isoDate(s);
    if (full) return full;
    const d = isoDate(s, endYear);
    if (!d) return null;
    return +d.slice(5, 7) > endMonth ? `${endYear - 1}${d.slice(4)}` : d; // December lines on a January statement
  };
  const acct = all.match(/account (?:number|no\.?|#)?[:\s]*[x*\d\s-]*?(\d{4})\b/i);
  if (acct) out.accountLast4 = acct[1];

  // Summary figures
  const pick = (re: RegExp) => {
    for (const l of lines) if (re.test(l)) { const v = lastAmount(l.replace(/\b\d+ (items?|deposits?|checks?)\b/i, "")); if (v !== null) return v; }
    return null;
  };
  out.opening = pick(/(beginning|previous|opening|starting|last statement) balance/i);
  out.closing = pick(/(ending|closing|new|this statement) balance/i);
  out.depositsTotal = pick(/^(total )?(deposits?|credits?|deposits ?(and|&|\/) ?(other )?(additions|credits)|additions)\b(?!.*balance)/i);
  const wd = pick(/^(total )?(withdrawals?|debits?|withdrawals ?(and|&|\/) ?(other )?(subtractions|debits)|subtractions)\b(?!.*balance)/i);
  const ch = pick(/^(total )?checks?( paid)?\b(?!.*balance)/i);
  out.withdrawalsTotal = wd !== null || ch !== null ? round2(Math.abs(wd ?? 0) + Math.abs(ch ?? 0)) : null;

  // Transactions
  let section: Section = null;
  let prevBalance: number | null = out.opening;
  const lineRe = new RegExp(`^(${DATE})\\s+(.*?)\\s*(${AMT})(?:\\s+(${AMT}))?$`);
  const checkTriple = new RegExp(`(?:^|\\s)(\\d{3,7})\\s?\\*?\\s+(${DATE})\\s+(${AMT})|(?:^|\\s)(${DATE})\\s+(\\d{3,7})\\s?\\*?\\s+(${AMT})`, "g");
  let last: ParsedLine | null = null;
  for (const l of lines) {
    const sec = sectionOf(l);
    if (sec !== undefined) { section = sec; last = null; continue; }
    if (section === "skip") continue;
    if (/^(total|subtotal)\b/i.test(l) || /balance/i.test(l) && !lineRe.test(l)) { last = null; continue; }

    if (section === "checks") {
      let any = false;
      for (const m of l.matchAll(checkTriple)) {
        const no = m[1] ?? m[5];
        const date = dateOf(m[2] ?? m[4]);
        const amt = money(m[3] ?? m[6]);
        if (!date || !amt) continue;
        out.lines.push({ date, description: `Check ${no}`, amount: -Math.abs(amt), checkNo: no.replace(/^0+/, "") });
        any = true;
      }
      if (any) { last = null; continue; }
    }

    const m = l.match(lineRe);
    if (m) {
      const date = dateOf(m[1]);
      const amt = money(m[3]);
      const bal = m[4] ? money(m[4]) : null;
      if (!date || !amt) continue;
      let desc = m[2].trim();
      let amount: number;
      if (bal !== null && prevBalance !== null) {
        amount = round2(bal - prevBalance);
        if (Math.abs(amount) !== Math.abs(amt)) amount = section === "in" ? Math.abs(amt) : -Math.abs(amt);
      } else if (amt < 0 || section === "out" || section === "checks") amount = -Math.abs(amt);
      else if (section === "in") amount = Math.abs(amt);
      else amount = /deposit|credit|transfer from|interest|refund|reversal/i.test(desc) ? Math.abs(amt) : -Math.abs(amt);
      if (bal !== null) prevBalance = bal;
      const chk = desc.match(/^(?:check|chk|ck)\s*#?\s*(\d{3,7})\b/i)?.[1] ?? (section === "checks" ? desc.match(/^(\d{3,7})\b/)?.[1] : undefined);
      if (chk && !/^check/i.test(desc)) desc = `Check ${chk} ${desc.replace(/^\d{3,7}\s*/, "")}`.trim();
      last = { date, description: desc, amount, checkNo: chk ? chk.replace(/^0+/, "") : null };
      out.lines.push(last);
      continue;
    }
    // A wrapped description line belongs to the line above.
    if (last && !new RegExp(AMT).test(l) && l.length < 80 && section !== null) last.description = `${last.description} ${l}`.trim();
  }

  if (!out.lines.length) out.warnings.push("No transactions were found in this PDF. Try the download from online banking (CSV or QFX) instead.");
  if (out.opening === null || out.closing === null) out.warnings.push("Couldn't read the opening or closing balance. Type them from the statement.");
  if (!out.periodStart && out.lines.length) out.periodStart = out.lines.reduce((m, x) => (x.date < m ? x.date : m), out.lines[0].date);
  if (!out.periodEnd && out.lines.length) out.periodEnd = out.lines.reduce((m, x) => (x.date > m ? x.date : m), out.lines[0].date);
  return out;
}

// ---------------------------------------------------------------------------
// The to-the-penny checks (the same ones the database runs on reconcile)
// ---------------------------------------------------------------------------

export type StatementCheck = { ok: boolean; label: string; detail: string };

export function checkStatement(s: {
  opening: number | null;
  closing: number | null;
  lines: { amount: number }[];
  depositsTotal?: number | null;
  withdrawalsTotal?: number | null;
  prevClosing?: number | null;
}): StatementCheck[] {
  const fmt = (n: number) => (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const out: StatementCheck[] = [];
  const total = s.lines.reduce((t, l) => t + cents(l.amount), 0);
  const dep = s.lines.filter((l) => l.amount > 0).reduce((t, l) => t + cents(l.amount), 0);
  const wd = -s.lines.filter((l) => l.amount < 0).reduce((t, l) => t + cents(l.amount), 0);
  if (s.prevClosing !== undefined && s.prevClosing !== null && s.opening !== null) {
    const ok = cents(s.prevClosing) === cents(s.opening);
    out.push({ ok, label: "Opening balance = last month's closing", detail: ok ? fmt(s.opening) : `Opening ${fmt(s.opening)}, last month closed at ${fmt(s.prevClosing)}` });
  }
  if (s.opening !== null && s.closing !== null) {
    const diff = cents(s.closing) - cents(s.opening) - total;
    out.push({
      ok: diff === 0,
      label: "Lines add up to the closing balance",
      detail: diff === 0 ? `${fmt(s.opening)} + ${fmt(total / 100)} = ${fmt(s.closing)}` : `Off by ${fmt(diff / 100)}. A line is missing, doubled, or has the wrong sign.`,
    });
  }
  if (s.depositsTotal !== null && s.depositsTotal !== undefined) {
    const ok = cents(s.depositsTotal) === dep;
    out.push({ ok, label: "Deposits match the statement total", detail: ok ? fmt(dep / 100) : `Lines ${fmt(dep / 100)}, statement says ${fmt(s.depositsTotal)}` });
  }
  if (s.withdrawalsTotal !== null && s.withdrawalsTotal !== undefined) {
    const ok = cents(s.withdrawalsTotal) === wd;
    out.push({ ok, label: "Withdrawals match the statement total", detail: ok ? fmt(wd / 100) : `Lines ${fmt(wd / 100)}, statement says ${fmt(s.withdrawalsTotal)}` });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Your own register: a Yardi bank register / check register export (xlsx or
// CSV). Optional extra source while you are still on Yardi.
// ---------------------------------------------------------------------------

export type RegisterEntry = { date: string; payee: string | null; description: string | null; checkNo: string | null; amount: number; eitherWay: boolean };

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && v && "result" in v) return cellText((v as { result: unknown }).result);
  if (typeof v === "object" && v && "text" in v) return String((v as { text: unknown }).text);
  return String(v);
};

export function parseRegisterRows(raw: unknown[][]): { entries: RegisterEntry[]; warning: string | null } {
  const rows = raw.map((r) => r.map(cellText));
  const found = findColumns(
    rows,
    {
      date: /^(date|check date|trans(action)? date|post(ing)? date|txn date)$/,
      payee: /^(payee|person|vendor|name|paid to|payee\/payer)/,
      check: /^(check|check ?(no|number|#)|chk|reference|ref|control|doc)/,
      payment: /^(payment|payments|withdrawal|withdrawals|debit|debits|check amount|disbursement)/,
      deposit: /^(deposit|deposits|receipt|receipts|credit|credits)/,
      amount: /^(amount|net amount|total)$/,
      desc: /^(description|memo|notes|remarks)/,
    },
    ["date"],
  );
  if (!found || (found.cols.amount === undefined && found.cols.payment === undefined && found.cols.deposit === undefined)) {
    return { entries: [], warning: "Couldn't find Date and Amount columns. Export the bank register with a header row." };
  }
  const c = found.cols;
  const entries: RegisterEntry[] = [];
  for (const r of rows.slice(found.header + 1)) {
    const date = isoDate(r[c.date]);
    if (!date) continue;
    let amount: number | null = null;
    let eitherWay = false;
    if (c.payment !== undefined || c.deposit !== undefined) {
      const p = c.payment !== undefined ? money(r[c.payment]) : null;
      const d = c.deposit !== undefined ? money(r[c.deposit]) : null;
      if (p) amount = -Math.abs(p);
      else if (d) amount = Math.abs(d);
    } else {
      amount = money(r[c.amount!]);
      eitherWay = true; // one Amount column: Yardi doesn't say which way, so match on the size alone
    }
    if (!amount) continue;
    entries.push({
      date,
      amount,
      eitherWay,
      payee: c.payee !== undefined ? r[c.payee].trim() || null : null,
      description: c.desc !== undefined ? r[c.desc].trim() || null : null,
      checkNo: c.check !== undefined ? r[c.check].trim().replace(/^0+/, "") || null : null,
    });
  }
  return { entries, warning: entries.length ? null : "No rows with a date and amount were found." };
}
