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
};
export type PayeeLedger = { property: string | null; entries: LedgerEntry[]; accounts: { account: string; total: number; count: number }[] };

export function isPayeeLedger(rows: Rows): boolean {
  return rows.slice(0, 6).some((r) => /payee ledger/i.test(str(r[0])));
}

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
    description: at("description"),
  };

  const entries: LedgerEntry[] = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    const vendor = str(r[c.payee]);
    const amount = r[c.amount];
    if (!vendor || typeof amount !== "number" || /total/i.test(str(r[0]))) continue;
    entries.push({
      vendor,
      invoiceNo: c.invoice >= 0 ? str(r[c.invoice]) : "",
      date: c.date >= 0 ? isoDate(r[c.date]) : null,
      account: c.account >= 0 ? str(r[c.account]) : "",
      amount: Math.round(amount * 100) / 100,
      description: c.description >= 0 ? str(r[c.description]) : "",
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
    .map(([account, v]) => ({ account, total: Math.round(v.total * 100) / 100, count: v.count }))
    .sort((x, y) => y.total - x.total);
  return { property, entries, accounts };
}

/** Accounts that hold construction cost by default (Yardi "Buildings" asset accounts). */
export function isConstructionAccount(account: string): boolean {
  return /^152\d*/.test(account.trim()) || /building|construction in progress|cip\b/i.test(account);
}

/**
 * Bank and loan costs that belong to the job even though Yardi books them
 * outside the Buildings account: loan interest (interest reserve), loan and
 * inspection fees taken by the lender, bank fees, builders risk insurance.
 * Loan principal and transfers are not costs and are left out.
 */
export function financingCategory(e: Pick<LedgerEntry, "account" | "description" | "vendor">): string | null {
  const acct = e.account.toLowerCase();
  const desc = e.description.toLowerCase();
  if (/interest/.test(acct) || /interest reserve|loan interest|note payable interest|interest payment/.test(desc)) return "Construction Loan Interest";
  if (/loan fee|origination|draw fee|inspection fee|commitment fee|closing cost|title fee|lender fee/.test(desc)) return "Loan Fees";
  if (/bank(ing)? fees?|bank charge|wire fee/.test(acct) || /bank fee|wire fee|service charge/.test(desc)) return "Bank Fees";
  if (/builders risk/.test(acct)) return "Builders Risk";
  return null;
}

// ---------------------------------------------------------------------------
// Category guessing for ledger rows. Keywords in the vendor name and bill
// description come first (a roofing bill from the framing sub is still
// roofing); when they find nothing, the category the user picked for that
// vendor is used.
// ---------------------------------------------------------------------------

const RULES: [RegExp, string][] = [
  [/electric association|\bmea\b|enstar|natural gas co|chugach electric|utility|utilities/, "Utilities"],
  [/builders risk|insurance/, "Builders Risk"],
  [/apprais/, "Appraisal"],
  [/survey/, "Surveys"],
  [/engineer/, "Engineering"],
  [/permit|fire marsh|inspection/, "Permits & Inspections"],
  [/concrete|foundation|footing/, "Foundation"],
  [/excavat|dirt work|gravel|grading|site work|sitework/, "Excavation & Sitework"],
  [/well drill|water well|water system/, "Water Systems"],
  [/septic|sewer|holding tank|anchorage tank/, "Septic & Sewer"],
  [/truss/, "Trusses"],
  [/mechanical|hvac|boiler|heating|furnace/, "Mechanical"],
  [/plumb/, "Plumbing"],
  [/electric/, "Electrical"],
  [/insulat/, "Insulation"],
  [/drywall|sheetrock|gypsum/, "Drywall"],
  [/carpet|flooring|\blvp\b|vinyl plank/, "Flooring"],
  [/cabinet|countertop|surface works|quartz|granite/, "Cabinets & Countertops"],
  [/millwork|woodwork|finish carpentry|trim\b/, "Finish Carpentry"],
  [/paint/, "Painting"],
  [/roof/, "Roofing"],
  [/siding/, "Siding"],
  [/gutter/, "Gutters"],
  [/garage door|window|\bdoors?\b|locksmith/, "Doors & Windows"],
  [/appliance/, "Appliances"],
  [/refuse|dumpster|trash|container/, "Dumpster & Trash"],
  [/clean/, "Cleaning"],
  [/freight|transport|barge|shipping|carlile|lynden/, "Freight"],
  [/lumber|builders choice|builders supply|builders firstsource|lowes|home depot|spenard/, "Lumber & Materials"],
];

const byRules = (text: string): string | null => {
  const t = text.toLowerCase();
  for (const [re, cat] of RULES) if (re.test(t)) return cat;
  return null;
};

export function guessCategory(vendor: string, description: string, known?: Map<string, string>): string | null {
  return byRules(`${vendor} ${description}`) ?? known?.get(vendor.trim().toLowerCase()) ?? null;
}

export const UNCATEGORIZED = "Uncategorized";
