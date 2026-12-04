// Readers for Yardi exports: the Job Cost Summary and the Payee Ledger.
// They take the sheet as rows of cell values, so they are easy to test.

export type Cell = string | number | Date | boolean | null | undefined;
export type Rows = Cell[][];

const num = (v: Cell): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1"));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
};
const str = (v: Cell): string => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v)).trim();
const isoDate = (v: Cell): string | null => {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = str(v);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

// ---------------------------------------------------------------------------
// Job Cost Summary
// ---------------------------------------------------------------------------

export type JobCostLine = {
  category: string;
  budget: number;
  originalContract: number;
  changeOrders: number;
  revisedContract: number;
  billedToDate: number;
  costToComplete: number;
};
export type JobCostJob = { name: string; lines: JobCostLine[] };
export type JobCostReport = { period: string | null; periodEnd: string | null; jobs: JobCostJob[] };

export function isJobCostSummary(rows: Rows): boolean {
  return rows.slice(0, 6).some((r) => /job cost summary/i.test(str(r[0])));
}

export function parseJobCostSummary(rows: Rows): JobCostReport {
  let period: string | null = null;
  let headerRow = -1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const first = str(rows[i][0]);
    const pm = first.match(/^Period\s*=\s*(.+)$/i);
    if (pm) period = pm[1].trim();
    if (/^job$/i.test(first) && /category/i.test(str(rows[i][1]))) headerRow = i;
  }
  if (headerRow < 0) throw new Error("This doesn't look like a Yardi Job Cost Summary (no Job / Category header).");

  // Column positions from the header, with the standard layout as fallback.
  const head = rows[headerRow].map((c) => str(c).toLowerCase());
  const sub = (rows[headerRow + 1] ?? []).map((c) => str(c).toLowerCase());
  const col = (test: (h: string, s: string) => boolean, fallback: number) => {
    const i = head.findIndex((h, idx) => test(h, sub[idx] ?? ""));
    return i >= 0 ? i : fallback;
  };
  const c = {
    budget: col((h) => h === "budget", 2),
    original: col((h, s) => h === "original" && s.includes("contract"), 3),
    co: col((h, s) => h === "contract" && s.includes("change"), 4),
    revised: col((h) => h === "revised", 5),
    billedToDate: col((h) => h.includes("billed to date"), 8),
    toComplete: col((h) => h.startsWith("cost to"), 9),
  };

  const jobs: JobCostJob[] = [];
  let current: JobCostJob | null = null;
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    const a = str(r[0]);
    const category = str(r[1]);
    if (/^total\b/i.test(a)) {
      current = null;
      continue;
    }
    if (/^grand total/i.test(a)) break;
    if (a && category) {
      current = { name: a, lines: [] };
      jobs.push(current);
    }
    if (!current || !category) continue;
    current.lines.push({
      category,
      budget: num(r[c.budget]),
      originalContract: num(r[c.original]),
      changeOrders: num(r[c.co]),
      revisedContract: num(r[c.revised]),
      billedToDate: num(r[c.billedToDate]),
      costToComplete: num(r[c.toComplete]),
    });
  }
  if (!jobs.length) throw new Error("No jobs found in the Job Cost Summary.");

  const end = period?.split("-").pop()?.trim().match(/^(\d{1,2})\/(\d{4})$/);
  const periodEnd = end ? new Date(Date.UTC(Number(end[2]), Number(end[1]), 0)).toISOString().slice(0, 10) : null;
  return { period, periodEnd, jobs };
}

// ---------------------------------------------------------------------------
// Payee Ledger
// ---------------------------------------------------------------------------

export type LedgerEntry = {
  vendor: string;
  invoiceNo: string;
  date: string | null;
  account: string;
  amount: number;
  description: string;
  /** Unpaid Amount column, when the report has it. */
  unpaid: number | null;
  /** Payment No column ("" when blank). */
  paymentNo: string;
  /** Payment Date column, when the report has it. */
  paymentDate: string | null;
};
export type PayeeLedger = { property: string | null; entries: LedgerEntry[]; accounts: { account: string; total: number; count: number }[] };

export function isPayeeLedger(rows: Rows): boolean {
  return rows.slice(0, 6).some((r) => /payee ledger/i.test(str(r[0])));
}

const cents = (n: number) => Math.round(n * 100) / 100;

export function parsePayeeLedger(rows: Rows): PayeeLedger {
  let property: string | null = null;
  let headerRow = -1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const first = str(rows[i][0]);
    const pm = first.match(/^Property\s*=\s*(.+)$/i);
    if (pm) property = pm[1].trim();
    if (/payee/i.test(str(rows[i][1])) && rows[i].some((v) => /^amount$/i.test(str(v)))) headerRow = i;
  }
  if (headerRow < 0) throw new Error("This doesn't look like a Yardi Payee Ledger (no Payee / Amount header).");
  const head = rows[headerRow].map((v) => str(v).toLowerCase());
  const at = (name: string) => head.indexOf(name);
  const c = {
    payee: at("payee"),
    invoice: at("invoice number"),
    date: at("invoice date"),
    account: at("expense account"),
    amount: at("amount"),
    unpaid: at("unpaid amount"),
    paymentNo: at("payment no"),
    paymentDate: at("payment date"),
    description: at("description"),
  };

  const entries: LedgerEntry[] = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    const vendor = str(r[c.payee]);
    const amount = r[c.amount];
    if (!vendor || typeof amount !== "number" || /total/i.test(str(r[0]))) continue;
    const unpaid = c.unpaid >= 0 ? r[c.unpaid] : null;
    entries.push({
      vendor,
      invoiceNo: c.invoice >= 0 ? str(r[c.invoice]) : "",
      date: c.date >= 0 ? isoDate(r[c.date]) : null,
      account: c.account >= 0 ? str(r[c.account]) : "",
      amount: cents(amount),
      description: c.description >= 0 ? str(r[c.description]) : "",
      unpaid: unpaid === null || unpaid === undefined || unpaid === "" ? null : cents(num(unpaid)),
      paymentNo: c.paymentNo >= 0 ? str(r[c.paymentNo]) : "",
      paymentDate: c.paymentDate >= 0 ? isoDate(r[c.paymentDate]) : null,
    });
  }

  const byAccount = new Map<string, { total: number; count: number }>();
  for (const e of entries) {
    const a = byAccount.get(e.account) ?? { total: 0, count: 0 };
    a.total += e.amount;
    a.count += 1;
    byAccount.set(e.account, a);
  }
  const accounts = [...byAccount.entries()]
    .map(([account, v]) => ({ account, total: cents(v.total), count: v.count }))
    .sort((x, y) => y.total - x.total);
  return { property, entries, accounts };
}

/** Accounts that hold construction cost by default (Yardi "Buildings" asset accounts). */
export function isConstructionAccount(account: string): boolean {
  return /^152\d*/.test(account.trim()) || /building|construction in progress|cip\b/i.test(account);
}

/**
 * Which ledger rows are job cost. Everything in the Buildings account counts.
 * A few other accounts hold real job cost too: loan interest, small loan and
 * draw inspection fees taken from the loan, builders risk and liability
 * insurance, property tax and licenses. Everything else is left out: card
 * payments (the purchases are already in Buildings), loan principal and
 * draws, owner money, deposits, receivables and rental operating costs.
 *
 * Returns null when the row is not job cost, "" when it is and the category
 * comes from the vendor, or the category the account decides.
 */
export function jobCostAccount(e: Pick<LedgerEntry, "account" | "description" | "amount">): string | null {
  const acct = e.account.toLowerCase();
  const desc = e.description.toLowerCase();
  if (isConstructionAccount(e.account)) return "";
  if (/credit card|suspense/.test(acct)) return null;
  if (/note payable interest|loan interest|construction interest/.test(acct)) return "Interest & Financing";
  if (/mortgage principal|loan payable|construction loan/.test(acct)) {
    // Small lender fees run through the loan account; the draws themselves are not cost.
    return Math.abs(e.amount) < 1000 && /fee|inspection/.test(desc) ? "Interest & Financing" : null;
  }
  if (/builders risk|general liability/.test(acct)) return "Insurance";
  if (/real property tax|property tax|licenses/.test(acct)) return "Taxes & Fees";
  return null;
}

const paid = (e: LedgerEntry) => e.unpaid !== null && Math.abs(e.unpaid) < 0.005;
const noPaymentNo = (e: LedgerEntry) => !e.paymentNo || /^n\/?a$/i.test(e.paymentNo);
const daysApart = (a: string | null, b: string | null) =>
  a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000 : Infinity;
const sameVendor = (a: LedgerEntry, b: LedgerEntry) => a.vendor.trim().toLowerCase() === b.vendor.trim().toLowerCase();
const CARD = /\b(amex|boa|visa|mastercard|card)\b/i;

/**
 * Bills that were entered twice. Two patterns, both checked against the
 * Harbor View audit:
 *  1. An unpaid copy (no payment number) of a bill that was already paid:
 *     same vendor and amount, dated within 7 days. Skipped when a matching
 *     reversal exists, because then the copy was already backed out.
 *  2. The same receipt entered once from the store and once from the card
 *     statement: same vendor, invoice number and amount, neither paid by
 *     check, different descriptions with a card named in one of them.
 * Same-invoice repeats split by building (same description, or paid with a
 * check) are real and are kept.
 * Returns the index of each duplicate copy with a short reason.
 */
export function findDuplicates(entries: LedgerEntry[]): Map<number, string> {
  const dup = new Map<number, string>();
  entries.forEach((a, i) => {
    if (dup.has(i) || a.amount <= 0) return;
    // 1. Unpaid copy of a paid bill.
    if (a.unpaid !== null && Math.abs(a.unpaid - a.amount) < 0.005 && noPaymentNo(a)) {
      const reversed = entries.some((r) => sameVendor(r, a) && Math.abs(r.amount + a.amount) < 0.005);
      const original = entries.findIndex(
        (b, j) => j !== i && !dup.has(j) && sameVendor(a, b) && Math.abs(a.amount - b.amount) < 0.005 && paid(b) && daysApart(a.date, b.date) <= 7,
      );
      if (!reversed && original >= 0) {
        dup.set(i, `Unpaid copy of a bill already paid (${entries[original].invoiceNo || "same amount"})`);
        return;
      }
    }
    // 2. Same receipt entered twice, once from the card.
    entries.forEach((b, j) => {
      if (j <= i || dup.has(j) || !sameVendor(a, b) || !a.invoiceNo || a.invoiceNo !== b.invoiceNo) return;
      if (Math.abs(a.amount - b.amount) >= 0.005 || !noPaymentNo(a) || !noPaymentNo(b)) return;
      if (a.description === b.description || !(CARD.test(a.description) || CARD.test(b.description))) return;
      if (daysApart(a.date, b.date) > 7) return;
      dup.set(j, `Same receipt ${a.invoiceNo} entered twice`);
    });
  });
  return dup;
}

// ---------------------------------------------------------------------------
// Category guessing for ledger rows. Known vendors come first (with a few
// split by what was bought), then the category the user picked for that
// vendor, then keywords in the vendor name and description.
// ---------------------------------------------------------------------------

type VendorRule = [RegExp, string | ((desc: string) => string)];

const bigBox = (d: string) =>
  /cabinet/.test(d)
    ? "Cabinets & Countertops"
    : /roof/.test(d)
      ? "Roofing Materials"
      : /\bdoors?\b|knob|pull|deadbolt|hinge|lockset/.test(d)
        ? "Doors & Hardware"
        : /finish|blind|vanit|mirror|faucet|toilet|light fixture|towel bar|shower|trim|appliance/.test(d)
          ? "Interior Finishes"
          : "Supplies, Tools & Small Materials";

const VENDORS: VendorRule[] = [
  [/liberty mechanical|shawn fuller/, "Plumbing & HVAC"],
  [/primary electric/, "Electrical"],
  [/denali consulting/, "Drywall & Paint"],
  [/ace concrete/, "Foundation"],
  [/a\+ insulation/, "Insulation"],
  [/wrucks/, "Flooring"],
  [/pristine woodwork|legendary homes|jz contracting/, "Interior Finishes"],
  [/whole ?sale cabinets|surface works|carlile/, "Cabinets & Countertops"],
  [/galco/, "Excavation & Sitework"],
  [/spenard|builders firstsource/, (d) => (/truss/.test(d) ? "Trusses" : "Lumber & Building Materials")],
  [
    /builders choice/,
    (d) => (/interior doors?/.test(d) ? "Doors & Hardware" : /window/.test(d) ? "Windows" : "Lumber & Building Materials"),
  ],
  [/e ?& ?d water|anchorage tank|pannone/, "Well & Septic"],
  [/matanuska electric|\bmea\b|enstar|chugach electric/, "Utility Connections"],
  [/denali refuse|frontier waste|dynamic cleaning/, "Dumpsters & Cleanup"],
  [/alaska custom containers|icebox/, "Temporary Facilities"],
  [/settlers? bay tesoro|settlers? bay lodge|circle k|three bears/, "Temp Heat & Fuel"],
  [/owens inspection|frosted ground|mars holding|matanuska-susitna borough/, "Permits, Engineering & Inspections"],
  [/lavender/, "Survey"],
  [/cbre|crosson/, "Appraisal & Loan Costs"],
  [/allen & peterson/, "Appliances"],
  [/greatland/, "Gutters"],
  [/shadow mountain|robinson millwork/, "Doors & Hardware"],
  [/durable construction/, "Framing & Siding"],
  [/premier alaska/, "Excavation & Sitework"],
  [/northland property/, "Paving"],
  [/land max/, "Landscaping"],
  [/knox company/, "Fire Safety & Access"],
  [/inkspot/, "Plans & Printing"],
  [/fuller group/, "Project Management"],
  [/mars investments/, "In-House Labor"],
  [/combs insurance/, "Insurance"],
  [/state of alaska/, "Taxes & Fees"],
  [/lowe'?s|home depot/, bigBox],
];

const RULES: [RegExp, string][] = [
  [/electric association|natural gas co|utility connection/, "Utility Connections"],
  [/builders risk|insurance/, "Insurance"],
  [/apprais/, "Appraisal & Loan Costs"],
  [/survey/, "Survey"],
  [/permit|fire marsh|inspection|engineer/, "Permits, Engineering & Inspections"],
  [/concrete|foundation|footing/, "Foundation"],
  [/excavat|dirt work|gravel|grading|site work|sitework/, "Excavation & Sitework"],
  [/well drill|water well|water system|septic|sewer|holding tank/, "Well & Septic"],
  [/truss/, "Trusses"],
  [/mechanical|hvac|boiler|heating|furnace|plumb/, "Plumbing & HVAC"],
  [/electric/, "Electrical"],
  [/insulat/, "Insulation"],
  [/drywall|sheetrock|gypsum|paint/, "Drywall & Paint"],
  [/carpet|flooring|\blvp\b|vinyl plank/, "Flooring"],
  [/cabinet|countertop|quartz|granite/, "Cabinets & Countertops"],
  [/millwork|woodwork|finish carpentry|trim\b/, "Interior Finishes"],
  [/roof/, "Roofing Materials"],
  [/framing|siding/, "Framing & Siding"],
  [/gutter/, "Gutters"],
  [/window/, "Windows"],
  [/garage door|\bdoors?\b|locksmith|hardware/, "Doors & Hardware"],
  [/appliance/, "Appliances"],
  [/refuse|dumpster|trash|clean/, "Dumpsters & Cleanup"],
  [/fuel|propane|heater/, "Temp Heat & Fuel"],
  [/lumber|builders supply|building supplies/, "Lumber & Building Materials"],
];

const byVendor = (vendor: string, description: string): string | null => {
  const v = vendor.toLowerCase();
  const d = description.toLowerCase();
  for (const [re, cat] of VENDORS) if (re.test(v)) return typeof cat === "string" ? cat : cat(d);
  return null;
};

const byRules = (text: string): string | null => {
  const t = text.toLowerCase();
  for (const [re, cat] of RULES) if (re.test(t)) return cat;
  return null;
};

export function guessCategory(vendor: string, description: string, known?: Map<string, string>): string | null {
  return (
    byVendor(vendor, description) ??
    known?.get(vendor.trim().toLowerCase()) ??
    byRules(`${vendor} ${description}`) ??
    null
  );
}

/** Category for a ledger row: the account decides first, then the vendor. */
export function ledgerCategory(e: LedgerEntry, known?: Map<string, string>): string {
  return jobCostAccount(e) || guessCategory(e.vendor, e.description, known) || UNCATEGORIZED;
}

export const UNCATEGORIZED = "Uncategorized";
