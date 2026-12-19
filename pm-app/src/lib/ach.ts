// Direct deposit (ACH) for subs, paid out of QuickBooks Bill Pay.
// Pure helpers only, so they can be tested without a database.

export type AchStatus = "none" | "asked" | "invited" | "ready";
export type PayMethod = "check" | "ach";

export type SubPaySetup = { pay_method: PayMethod | null; ach_status: AchStatus };

/** Direct deposit is only used once the bank details are in QuickBooks. */
export const paysByAch = (s: SubPaySetup | null | undefined) => !!s && s.pay_method === "ach" && s.ach_status === "ready";

/** Staff-facing words for where a sub's direct deposit setup stands. */
export function achLabel(s: SubPaySetup): { text: string; badge: string } {
  if (s.pay_method !== "ach") return { text: s.pay_method === "check" ? "Paid by check" : "Hasn't picked (check)", badge: "draft" };
  switch (s.ach_status) {
    case "asked":
      return { text: "Wants direct deposit: send the QuickBooks form", badge: "declined" };
    case "invited":
      return { text: "Direct deposit: waiting on the sub's bank form", badge: "punch_list" };
    case "ready":
      return { text: "Direct deposit (ACH) ready", badge: "signed" };
    default:
      return { text: "Paid by check", badge: "draft" };
  }
}

/** Sub-facing words for the same thing. */
export function achLabelForSub(s: SubPaySetup): string {
  if (s.pay_method !== "ach") return s.pay_method === "check" ? "You get paid by check." : "You haven't picked yet, so you get paid by check.";
  switch (s.ach_status) {
    case "asked":
      return "You asked for direct deposit. Watch your email for a secure form from QuickBooks (Intuit) to add your bank account.";
    case "invited":
      return "QuickBooks emailed you a secure form. Fill it in, then tap \"I added my bank\" below.";
    case "ready":
      return "You're set up for direct deposit. Payments land in your bank 3 to 5 business days after we send them.";
    default:
      return "You get paid by check.";
  }
}

/** How a payment was made: what the staff picked, else the sub's own setup. */
export function resolvePaidMethod(picked: string | null | undefined, sub: SubPaySetup | null | undefined): PayMethod {
  if (picked === "ach" || picked === "check") return picked;
  return paysByAch(sub) ? "ach" : "check";
}

/** The reference shown on statements and lien waivers. */
export function paidRef(method: PayMethod, ref: string | null | undefined): string | null {
  const r = (ref ?? "").trim();
  if (method === "ach") return r ? (/^ach\b/i.test(r) ? r : `ACH ${r}`) : "ACH";
  return r || null;
}

/** Add business days (Mon to Fri; bank holidays not counted) to a YYYY-MM-DD date. */
export function addBusinessDays(iso: string, days: number): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}

/** QuickBooks standard ACH: 3 to 5 business days. Returns the latest day it should land. */
export const achArrivesBy = (paidDate: string) => addBusinessDays(paidDate, 5);

/** A QuickBooks BillPayment, trimmed to what we read. */
export type QboBillPayment = {
  Id: string;
  TxnDate: string;
  DocNumber?: string;
  PayType?: string;
  Line?: { LinkedTxn?: { TxnId: string; TxnType: string }[] }[];
};

/** Which payment paid each bill (by QuickBooks bill id). The latest payment wins. */
export function paymentsByBill(payments: QboBillPayment[]): Map<string, QboBillPayment> {
  const out = new Map<string, QboBillPayment>();
  for (const p of payments) {
    for (const line of p.Line ?? []) {
      for (const t of line.LinkedTxn ?? []) {
        if (t.TxnType !== "Bill") continue;
        const had = out.get(t.TxnId);
        if (!had || had.TxnDate <= p.TxnDate) out.set(t.TxnId, p);
      }
    }
  }
  return out;
}

/**
 * What to record here for a bill QuickBooks says is paid. A plain number on a
 * check payment is a check #. Anything else from a sub set up for direct
 * deposit is taken as ACH (Bill Pay records its transfers without a check #).
 */
export function paymentFromQbo(p: QboBillPayment | undefined, sub: SubPaySetup | null | undefined, fallbackDate: string) {
  const doc = (p?.DocNumber ?? "").trim();
  const isCheckNo = /^\d{1,8}$/.test(doc) && p?.PayType !== "CreditCard";
  const method: PayMethod = isCheckNo ? "check" : paysByAch(sub) ? "ach" : "check";
  return {
    paid_date: p?.TxnDate?.slice(0, 10) ?? fallbackDate,
    paid_method: method,
    paid_ref: method === "ach" ? paidRef("ach", doc || null) : doc || null,
  };
}
