// Vendor ledgers: every bill from one vendor across all jobs, like Yardi's
// vendor page. A vendor is a name. Bills come from two places:
//   - cost lines (Yardi imports and costs typed in by hand), by vendor name
//   - sub invoices, for the sub with that name
// Cost lines made from a sub invoice are skipped so nothing shows twice.

export const vendorKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

export type CostRow = {
  id: string;
  project_id: string;
  vendor: string | null;
  invoice_no: string | null;
  entry_date: string | null;
  account: string | null;
  category: string | null;
  description: string | null;
  amount: number | string;
  source: string;
  payment_no?: string | null;
  payment_date?: string | null;
  unpaid?: number | string | null;
};

export type SubInvoiceRow = {
  id: string;
  sub_id: string;
  project_id: string;
  invoice_no: string | null;
  invoice_date: string;
  amount: number | string;
  description: string | null;
  status: string;
  paid_date: string | null;
  paid_ref?: string | null;
};

export type LedgerRow = {
  key: string;
  invoiceNo: string;
  date: string | null;
  projectId: string;
  account: string;
  amount: number;
  /** null when we don't know (older imports, costs typed in by hand). */
  unpaid: number | null;
  checkNo: string;
  checkDate: string | null;
  description: string;
  status: string | null;
  from: "import" | "manual" | "sub";
};

export function ledgerRows(costs: CostRow[], subInvoices: SubInvoiceRow[]): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const c of costs) {
    if (c.source === "sub_invoice") continue;
    const imported = c.source !== "manual";
    rows.push({
      key: `c-${c.id}`,
      invoiceNo: c.invoice_no ?? "",
      date: c.entry_date,
      projectId: c.project_id,
      account: c.account || c.category || "",
      amount: Number(c.amount),
      unpaid: c.unpaid === null || c.unpaid === undefined ? null : Number(c.unpaid),
      checkNo: c.payment_no ?? "",
      checkDate: c.payment_date ?? null,
      description: c.description ?? "",
      status: null,
      from: imported ? "import" : "manual",
    });
  }
  for (const i of subInvoices) {
    if (i.status === "rejected") continue;
    const paid = i.status === "paid";
    rows.push({
      key: `s-${i.id}`,
      invoiceNo: i.invoice_no ?? "",
      date: i.invoice_date,
      projectId: i.project_id,
      account: "Sub invoice",
      amount: Number(i.amount),
      unpaid: paid ? 0 : Number(i.amount),
      checkNo: i.paid_ref ?? "",
      checkDate: paid ? i.paid_date : null,
      description: i.description ?? "",
      status: i.status,
      from: "sub",
    });
  }
  return rows.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.invoiceNo.localeCompare(b.invoiceNo));
}

export type VendorSummary = { key: string; name: string; bills: number; total: number; unpaid: number; last: string | null; subId: string | null };

/** One line per vendor (names matched without caring about case or extra spaces). */
export function vendorList(costs: CostRow[], subs: { id: string; name: string }[], subInvoices: SubInvoiceRow[]): VendorSummary[] {
  const out = new Map<string, VendorSummary>();
  const get = (name: string) => {
    const key = vendorKey(name);
    let v = out.get(key);
    if (!v) {
      v = { key, name: name.trim(), bills: 0, total: 0, unpaid: 0, last: null, subId: null };
      out.set(key, v);
    }
    return v;
  };
  for (const s of subs) get(s.name).subId = s.id;
  const subById = new Map(subs.map((s) => [s.id, s.name]));
  const add = (v: VendorSummary, r: LedgerRow) => {
    v.bills += 1;
    v.total += r.amount;
    v.unpaid += r.unpaid ?? 0;
    if (r.date && (!v.last || r.date > v.last)) v.last = r.date;
  };
  for (const c of costs) {
    if (!c.vendor?.trim() || c.source === "sub_invoice") continue;
    for (const r of ledgerRows([c], [])) add(get(c.vendor), r);
  }
  for (const i of subInvoices) {
    const name = subById.get(i.sub_id);
    if (!name) continue;
    for (const r of ledgerRows([], [i])) add(get(name), r);
  }
  return [...out.values()].filter((v) => v.bills > 0 || v.subId).sort((a, b) => a.name.localeCompare(b.name));
}
