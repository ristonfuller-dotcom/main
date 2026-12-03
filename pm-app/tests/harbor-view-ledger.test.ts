// Checks the payee ledger import rules against the real Harbor View ledger
// and the line-by-line audit. The files hold real financial data, so they
// live only in the shared project folder and are never committed; the test
// skips itself when they are not there.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readFirstSheet } from "@/lib/importers/xlsx";
import { findDuplicates, jobCostAccount, ledgerCategory, parsePayeeLedger } from "@/lib/importers/yardi";
import ExcelJS from "exceljs";

const LEDGER = "/mnt/project-files/yardi-imports/Harbor View Payee Ledger.xlsx";
const AUDIT = "/mnt/project-files/harbor-view-audit/Harbor View cost audit 2026-12-02.xlsx";
const have = existsSync(LEDGER) && existsSync(AUDIT);

const buf = (p: string) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

describe.skipIf(!have)("Harbor View ledger import", () => {
  it("matches the audit total and categories", async () => {
    const ledger = parsePayeeLedger(await readFirstSheet(buf(LEDGER)));
    const picked = ledger.entries.filter((e) => jobCostAccount(e) !== null);
    const dups = findDuplicates(picked);
    const kept = picked.filter((_, i) => !dups.has(i));
    const total = Math.round(kept.reduce((s, e) => s + e.amount, 0) * 100) / 100;

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf(AUDIT));
    const ws = wb.getWorksheet("Every line")!;
    const audit: { status: string; category: string; amount: number }[] = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const v = row.values as unknown[];
      audit.push({ status: String(v[2]), category: String(v[3] ?? ""), amount: Number(v[9]) });
    });
    expect(audit).toHaveLength(ledger.entries.length);

    expect(dups.size).toBe(7);
    expect(Math.round([...dups.keys()].reduce((s, i) => s + picked[i].amount, 0) * 100) / 100).toBe(8438.1);
    expect(total).toBe(2543867.91);

    // Category totals should line up with the audit's.
    const sum = (m: Map<string, number>, k: string, a: number) => m.set(k, (m.get(k) ?? 0) + a);
    const mine = new Map<string, number>();
    for (const e of kept) sum(mine, ledgerCategory(e), e.amount);
    const theirs = new Map<string, number>();
    for (const a of audit) if (/^(Included|ADD)/.test(a.status)) sum(theirs, a.category, a.amount);
    const off: string[] = [];
    for (const k of new Set([...mine.keys(), ...theirs.keys()])) {
      const d = Math.round(((mine.get(k) ?? 0) - (theirs.get(k) ?? 0)) * 100) / 100;
      if (Math.abs(d) > 500) off.push(`${k}: ${d}`);
    }
    // Lowes / Home Depot are split by description, so a few small rows can land differently.
    expect(off).toEqual([]);
    expect(mine.get("Uncategorized") ?? 0).toBe(0);
  });
});
