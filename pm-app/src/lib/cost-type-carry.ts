// A Yardi re-import deletes the last import's cost rows and inserts the new
// file's. Rows someone moved to another cost type (say, Not job cost) must
// keep that type, so before the delete we read the types picked on the old
// rows and put them on the matching new rows. Pure, so it's easy to test.
import { isCostType, type CostType } from "./cost-groups";

type Row = Record<string, unknown>;

const part = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim().toLowerCase());
const money = (v: unknown) => (v === null || v === undefined || v === "" ? "" : Number(v).toFixed(2));

/**
 * What identifies a Payee Ledger bill from one import to the next. Payment
 * number, date and unpaid amount are left out: they change once the bill is paid.
 */
export const ledgerKey = (r: Row) =>
  [part(r.entry_date), part(r.vendor), part(r.invoice_no), money(r.amount), part(r.account), part(r.description)].join("|");

/** A job cost report snapshot has one row per category. */
export const snapshotKey = (r: Row) => part(r.category);

/**
 * Put each old row's picked type on the new rows with the same key. When old
 * rows sharing a key had different types, it's not clear which new row is
 * which, so those are left on their category's type and counted as unsure.
 */
export function carryCostTypes<T extends Row>(
  old: Row[],
  next: T[],
  keyOf: (r: Row) => string,
): { rows: (T & { cost_type?: CostType })[]; kept: number; unsure: number } {
  const picked = new Map<string, CostType | null>(); // null = old rows disagree
  const plain = new Set<string>(); // keys that also had a row on its category's type
  for (const o of old) {
    const k = keyOf(o);
    if (!isCostType(o.cost_type)) {
      plain.add(k);
      continue;
    }
    picked.set(k, picked.has(k) && picked.get(k) !== o.cost_type ? null : o.cost_type);
  }
  for (const k of plain) if (picked.has(k)) picked.set(k, null);
  let kept = 0;
  let unsure = 0;
  const rows = next.map((r) => {
    const k = keyOf(r);
    if (!picked.has(k)) return r;
    const t = picked.get(k);
    if (!t) {
      unsure += 1;
      return r;
    }
    kept += 1;
    return { ...r, cost_type: t };
  });
  return { rows, kept, unsure };
}
