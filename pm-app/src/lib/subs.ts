import { achArrivesBy } from "./ach";
import type { SplitNote, SplitPart } from "./bill-split";
import { round2 } from "./estimate-math";

export type SubInvoice = {
  id: string;
  subcontract_id: string;
  sub_id: string;
  project_id: string;
  invoice_no: string | null;
  invoice_date: string;
  amount: number;
  description: string | null;
  due_date?: string | null;
  period_from?: string | null;
  period_to?: string | null;
  notes?: string | null;
  status: "submitted" | "approved" | "paid" | "rejected";
  reject_reason: string | null;
  paid_date: string | null;
  paid_ref?: string | null;
  paid_method?: "check" | "ach" | null;
  created_at: string;
  waiver_status?: "none" | "conditional" | "unconditional";
  retainage_held?: number;
  is_retainage_release?: boolean;
  /** The last payment on this contract, so its waivers are the final ones. */
  is_final?: boolean;
  /** Set when a payment on this bill was returned or reversed. */
  payment_returned_at?: string | null;
  payment_returned_note?: string | null;
  payment_returns?: number;
  /** Part of amount that is extra work. In the contract only once this bill is approved. */
  extra_amount?: number;
  extra_reason?: string | null;
  /** Extra work taken off this bill when it was approved, and why. */
  extra_denied_amount?: number | null;
  extra_denied_reason?: string | null;
  /** Which trade the extra work is in, on a contract with a price for each trade. */
  extra_account?: string | null;
  /** The bill's parts by trade. Null = all the contract's own trade. */
  split?: SplitPart[] | null;
  /** Where a new bill's split came from and what to check. Null once the office saves its own. */
  split_note?: SplitNote | null;
  /** What the PDF doesn't show of who it should be made out to. Empty = all there. Null = not read. */
  made_out_missing?: ("owner" | "address")[] | null;
};

/** Extra work a sub asked about before billing it. */
export type ExtraRequest = {
  id: string;
  subcontract_id: string;
  sub_id: string;
  project_id: string;
  amount: number;
  reason: string;
  status: "open" | "approved" | "denied" | "withdrawn";
  answer_note: string | null;
  created_at: string;
};

/** A change the office wants on a signed contract, waiting for the sub's yes or no. */
export type ChangeToAnswer = { id: string; subcontract_id: string; project_id: string; number: number; title: string; description: string | null; sub_change: number; asked_at: string };

export type Subcontract = {
  id: string;
  project_id: string;
  scope_id: string | null;
  sub_id: string;
  budget_line_id: string | null;
  title: string;
  amount: number;
  created_at: string;
  retainage_pct?: number;
  sign_required?: boolean;
  signed_at?: string | null;
  signed_name?: string | null;
  signed_how?: "portal" | "paper" | null;
  terms?: string | null;
  sent_at?: string | null;
  scope_of_work?: string | null;
  start_date?: string | null;
  finish_date?: string | null;
  special_terms?: string | null;
  /** Each trade's price, on a contract that covers several. */
  trade_prices?: SplitPart[] | null;
};

/** Does this contract still need the sub's signature? */
export const needsSignature = (c: Pick<Subcontract, "sign_required" | "signed_at">) => c.sign_required !== false && !c.signed_at;

export const WAIVER_LABEL: Record<string, string> = { none: "No waiver", conditional: "Conditional waiver", unconditional: "Unconditional waiver" };

export const INVOICE_STATUS_LABEL: Record<SubInvoice["status"], string> = {
  submitted: "Waiting for approval",
  approved: "Approved",
  paid: "Paid",
  rejected: "Rejected",
};
export const INVOICE_BADGE: Record<SubInvoice["status"], string> = {
  submitted: "sent",
  approved: "active",
  paid: "done",
  rejected: "declined",
};
export const SCOPE_STATUS_LABEL: Record<string, string> = {
  draft: "Draft, not sent",
  bidding: "Taking bids",
  awarded: "Awarded",
  closed: "Closed",
};
export const SCOPE_BADGE: Record<string, string> = { draft: "draft", bidding: "bidding", awarded: "signed", closed: "done" };
export const BID_STATUS_LABEL: Record<string, string> = {
  submitted: "Bid sent",
  awarded: "Awarded",
  not_selected: "Not selected",
  withdrawn: "Withdrawn",
};

export type Ledger = { contract: number; billed: number; approved: number; paid: number; waiting: number; unpaid: number; remaining: number; retainageHeld: number };

export type LedgerInvoice = Pick<SubInvoice, "amount" | "status"> & Partial<Pick<SubInvoice, "retainage_held" | "is_retainage_release" | "extra_amount">>;

/** Extra work on a bill that hasn't been approved, so it isn't in the contract yet. */
export const pendingExtra = (i: { status: string; extra_amount?: number | string | null }) => (i.status === "submitted" ? Number(i.extra_amount ?? 0) : 0);

/**
 * Contract vs billed vs paid for one subcontract (or several added up).
 * With retainage, "paid" is what actually went out: each invoice less what
 * was held, plus any retainage released.
 */
export function ledger(contracts: Pick<Subcontract, "amount">[], invoices: LedgerInvoice[]): Ledger {
  const work = invoices.filter((i) => !i.is_retainage_release);
  const releases = invoices.filter((i) => i.is_retainage_release && i.status !== "rejected");
  const sum = (list: LedgerInvoice[], f: (i: LedgerInvoice) => boolean, v: (i: LedgerInvoice) => number = (i) => Number(i.amount)) =>
    round2(list.filter(f).reduce((s, i) => s + v(i), 0));
  const contract = round2(contracts.reduce((s, c) => s + Number(c.amount), 0));
  const billed = sum(work, (i) => i.status !== "rejected");
  const held = sum(work, (i) => i.status === "approved" || i.status === "paid", (i) => Number(i.retainage_held ?? 0));
  const net = (i: LedgerInvoice) => Number(i.amount) - Number(i.retainage_held ?? 0);
  return {
    contract,
    billed,
    approved: sum(work, (i) => i.status === "approved" || i.status === "paid"),
    paid: round2(sum(work, (i) => i.status === "paid", net) + sum(releases, (i) => i.status === "paid")),
    waiting: sum(work, (i) => i.status === "submitted"),
    // Billed but not paid yet: waiting for approval, or approved and waiting on a check.
    unpaid: sum(work, (i) => i.status === "submitted" || i.status === "approved", net),
    // Extra work waiting for approval isn't in the contract yet, so it doesn't use any up.
    remaining: round2(contract - billed + sum(work, () => true, pendingExtra)),
    retainageHeld: round2(held - sum(releases, () => true)),
  };
}

/**
 * The lien waivers a sub still owes: a conditional one for each invoice sent
 * or approved, and an unconditional one for each payment made. The
 * unconditional one isn't due until the money has had time to clear (5
 * business days, for a check or a direct deposit), so nobody is pushed to
 * give up rights for money they don't have. It can be signed sooner.
 */
export function waiversToSign<T extends Pick<SubInvoice, "status" | "waiver_status" | "paid_date">>(invoices: T[], today: string) {
  return invoices
    .map((i) => {
      if (i.status === "paid" && i.waiver_status !== "unconditional") {
        const lands = i.paid_date ? achArrivesBy(i.paid_date) : null;
        return { i, kind: "unconditional" as const, lands, due: !lands || lands <= today };
      }
      return (i.status === "approved" || i.status === "submitted") && (i.waiver_status ?? "none") === "none"
        ? { i, kind: "conditional" as const, lands: null, due: true }
        : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
}
