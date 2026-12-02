import { describe, expect, it } from "vitest";
import { checkStatement, money, parseCsvStatement, parseOfxStatement, parseStatementText } from "@/lib/bank/parse";
import { autoLabel, autoMatch, candidatesFor, type BookItem } from "@/lib/bank/match";

describe("money", () => {
  it("reads bank formats", () => {
    expect(money("$1,234.56")).toBe(1234.56);
    expect(money("(1,234.56)")).toBe(-1234.56);
    expect(money("1,234.56-")).toBe(-1234.56);
    expect(money("-12.00")).toBe(-12);
    expect(money("abc")).toBeNull();
  });
});

describe("PDF statement text", () => {
  const text = [
    "Northrim Bank",
    "Account Number XXXXXX4821",
    "Statement Period 11/01/2026 through 11/30/2026",
    "Beginning Balance $52,310.14",
    "Deposits and Other Credits 2 $65,250.00",
    "Checks 2 $12,100.00",
    "Withdrawals and Other Debits 2 $3,515.00",
    "Ending Balance $101,945.14",
    "DEPOSITS AND OTHER CREDITS",
    "11/05 DEPOSIT DRAW 3 HARBOR VIEW 61,250.00",
    "11/18 MOBILE DEPOSIT 4,000.00",
    "CHECKS",
    "1041 11/09 9,600.00 1043* 11/21 2,500.00",
    "WITHDRAWALS AND OTHER DEBITS",
    "11/12 ACH DEBIT DURABLE CONSTRUC 3,500.00",
    "PAYMENT",
    "11/30 SERVICE CHARGE 15.00",
    "DAILY BALANCE",
    "11/05 113,560.14 11/09 103,960.14",
  ];
  const s = parseStatementText(text);
  it("reads the summary", () => {
    expect(s.periodStart).toBe("2026-11-01");
    expect(s.periodEnd).toBe("2026-11-30");
    expect(s.opening).toBe(52310.14);
    expect(s.closing).toBe(101945.14);
    expect(s.depositsTotal).toBe(65250);
    expect(s.withdrawalsTotal).toBe(15615);
    expect(s.accountLast4).toBe("4821");
  });
  it("reads every line with the right sign", () => {
    expect(s.lines.map((l) => [l.date, l.amount, l.checkNo])).toEqual([
      ["2026-11-05", 61250, null],
      ["2026-11-18", 4000, null],
      ["2026-11-09", -9600, "1041"],
      ["2026-11-21", -2500, "1043"],
      ["2026-11-12", -3500, null],
      ["2026-11-30", -15, null],
    ]);
    expect(s.lines[4].description).toBe("ACH DEBIT DURABLE CONSTRUC PAYMENT");
  });
  it("ties to the penny", () => {
    expect(checkStatement({ ...s, prevClosing: 52310.14 }).every((c) => c.ok)).toBe(true);
    const missing = checkStatement({ ...s, lines: s.lines.slice(1) });
    expect(missing.find((c) => c.label.startsWith("Lines"))?.ok).toBe(false);
    expect(checkStatement({ ...s, prevClosing: 52310.15 })[0].ok).toBe(false);
  });
  it("puts December lines on a January statement in the old year", () => {
    const j = parseStatementText(["Statement Period 12/15/2026 - 01/14/2027", "DEPOSITS", "12/20 DEPOSIT 100.00", "01/03 DEPOSIT 50.00"]);
    expect(j.lines.map((l) => l.date)).toEqual(["2026-12-20", "2027-01-03"]);
  });
  it("uses a running balance for the sign when there is one", () => {
    const r = parseStatementText(["Beginning Balance 1,000.00", "Ending Balance 1,400.00", "Statement Period 11/01/2026 - 11/30/2026",
      "Transactions", "11/02 ONLINE TRANSFER 500.00 1,500.00", "11/03 POS PURCHASE LOWES 100.00 1,400.00"]);
    expect(r.lines.map((l) => l.amount)).toEqual([500, -100]);
  });
});

describe("downloads", () => {
  it("reads a CSV with debit and credit columns, newest first", () => {
    const s = parseCsvStatement(
      'Date,Description,Check Number,Debit,Credit,Balance\r\n11/20/2026,"MOBILE DEPOSIT",,,"4,000.00","10,000.00"\r\n11/09/2026,CHECK,1041,"9,600.00",,"6,000.00"\r\n',
    );
    expect(s.lines.map((l) => [l.date, l.amount, l.checkNo])).toEqual([["2026-11-09", -9600, "1041"], ["2026-11-20", 4000, null]]);
    expect(s.opening).toBe(15600);
    expect(s.closing).toBe(10000);
  });
  it("reads OFX/QFX", () => {
    const s = parseOfxStatement(`<OFX><BANKACCTFROM><ACCTID>123454821</BANKACCTFROM><BANKTRANLIST><DTSTART>20261101<DTEND>20261130
<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20261109120000<TRNAMT>-9600.00<CHECKNUM>1041<NAME>CHECK 1041</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261105<TRNAMT>61250.00<NAME>DEPOSIT</STMTTRN></BANKTRANLIST>
<LEDGERBAL><BALAMT>101945.14<DTASOF>20261130</LEDGERBAL></OFX>`);
    expect(s.lines.map((l) => l.amount)).toEqual([61250, -9600]);
    expect(s.closing).toBe(101945.14);
    expect(s.opening).toBe(50295.14);
    expect(s.accountLast4).toBe("4821");
  });
});

describe("matching", () => {
  const items: BookItem[] = [
    { kind: "draw", id: "d1", date: "2026-11-03", amount: 61250, checkNo: null, label: "Draw 3", name: "Harbor View" },
    { kind: "sub_invoice", id: "s1", date: "2026-11-02", amount: -9600, checkNo: "1041", label: "Arctic Plumbing", name: "Arctic Plumbing" },
    { kind: "sub_invoice", id: "s2", date: "2026-11-10", amount: -3500, checkNo: null, label: "Durable", name: "Durable Construction" },
    { kind: "cost_entry", id: "c1", date: "2026-11-11", amount: -3500, checkNo: null, label: "Lumber", name: "Spenard Builders" },
    { kind: "book_entry", id: "b1", date: "2026-11-15", amount: 4000, eitherWay: true, checkNo: null, label: "Rent", name: null },
  ];
  const line = (id: string, date: string, amount: number, description: string, checkNo: string | null = null) =>
    ({ id, date, amount, description, checkNo, matchId: null, label: null });
  const lines = [
    line("a", "2026-11-05", 61250, "DEPOSIT"),
    line("b", "2026-11-09", -9600, "CHECK 1041", "1041"),
    line("c", "2026-11-12", -3500, "ACH DEBIT DURABLE CONSTRUC"),
    line("d", "2026-11-18", 4000, "MOBILE DEPOSIT"),
    line("e", "2026-11-30", -15, "SERVICE CHARGE"),
  ];
  it("matches the sure ones and leaves the close calls", () => {
    const m = autoMatch(lines, items);
    expect(Object.fromEntries(m.map((x) => [x.lineId, x.item.id]))).toEqual({ a: "d1", b: "s1", d: "b1" });
  });
  it("ranks the payee name first on a close call", () => {
    expect(candidatesFor(lines[2], items)[0].item.id).toBe("s2");
  });
  it("doesn't match money going the wrong way or far-off dates", () => {
    expect(candidatesFor(line("x", "2026-11-05", -61250, "WIRE"), items)).toEqual([]);
    expect(candidatesFor(line("y", "2027-03-05", 61250, "DEPOSIT"), items)).toEqual([]);
  });
  it("labels bank fees", () => {
    expect(autoLabel("SERVICE CHARGE", -15)).toBe("Bank fee");
    expect(autoLabel("ONLINE TRANSFER TO SAV 1234", -500)).toBe("Transfer between accounts");
    expect(autoLabel("DEPOSIT", 100)).toBeNull();
  });
});

import { parseRegisterRows } from "@/lib/bank/parse";
describe("Yardi register export", () => {
  it("reads payment and deposit columns", () => {
    const { entries } = parseRegisterRows([
      ["Bank Register"],
      ["Date", "Reference", "Person", "Payment", "Deposit", "Notes"],
      [new Date("2026-11-02T00:00:00Z"), "001041", "Arctic Plumbing", 9600, null, "Rough in"],
      ["11/15/2026", "", "Tenant rent", "", "4,000.00", ""],
    ]);
    expect(entries.map((e) => [e.date, e.amount, e.checkNo, e.payee])).toEqual([
      ["2026-11-02", -9600, "1041", "Arctic Plumbing"],
      ["2026-11-15", 4000, null, "Tenant rent"],
    ]);
  });
});
