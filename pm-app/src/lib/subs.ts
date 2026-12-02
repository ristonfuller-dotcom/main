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
  status: "submitted" | "approved" | "paid" | "rejected";
  reject_reason: string | null;
  paid_date: string | null;
  created_at: string;
};

export type Subcontract = {
  id: string;
  project_id: string;
  scope_id: string | null;
  sub_id: string;
  budget_line_id: string | null;
  title: string;
  amount: number;
  created_at: string;
};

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
  draft: "Draft",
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

export type Ledger = { contract: number; billed: number; approved: number; paid: number; waiting: number; remaining: number };

/** Contract vs billed vs paid for one subcontract (or several added up). */
export function ledger(contracts: Pick<Subcontract, "amount">[], invoices: Pick<SubInvoice, "amount" | "status">[]): Ledger {
  const sum = (f: (i: Pick<SubInvoice, "amount" | "status">) => boolean) =>
    round2(invoices.filter(f).reduce((s, i) => s + Number(i.amount), 0));
  const contract = round2(contracts.reduce((s, c) => s + Number(c.amount), 0));
  const billed = sum((i) => i.status !== "rejected");
  return {
    contract,
    billed,
    approved: sum((i) => i.status === "approved" || i.status === "paid"),
    paid: sum((i) => i.status === "paid"),
    waiting: sum((i) => i.status === "submitted"),
    remaining: round2(contract - billed),
  };
}
