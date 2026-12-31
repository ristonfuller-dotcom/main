export type ChangeOrder = {
  id: string;
  project_id: string;
  number: number;
  title: string;
  description: string | null;
  budget_line_id: string | null;
  new_category: string | null;
  cost_change: number;
  price_change: number;
  subcontract_id: string | null;
  sub_change: number;
  days_change: number;
  status: "draft" | "sent" | "approved" | "declined" | "void";
  sent_at: string | null;
  approved_at: string | null;
  approved_by_name: string | null;
  approved_in_house: boolean;
  decline_reason: string | null;
  /** Set when the sub was asked to agree; the answer comes back on the contract page. */
  sub_asked_at?: string | null;
  /** The approved change order this sub's part came from. */
  from_change_order_id?: string | null;
};

export const CO_STATUS_LABEL: Record<ChangeOrder["status"], string> = {
  draft: "Draft",
  sent: "Waiting for client",
  approved: "Approved",
  declined: "Declined",
  void: "Void",
};
export const CO_BADGE: Record<ChangeOrder["status"], string> = {
  draft: "draft",
  sent: "sent",
  approved: "signed",
  declined: "declined",
  void: "done",
};
