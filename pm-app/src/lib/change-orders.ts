import { date } from "./format";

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
  /** The schedule task it changes. The client has to sign before that work starts. */
  before_task_id?: string | null;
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

export type CoTask = { id: string; name: string; start_date: string | null; status: string };
export const coTaskOption = (t: CoTask) => ({ id: t.id, label: `${t.name}${t.status !== "not_started" ? " (started)" : t.start_date ? ` (starts ${date(t.start_date)})` : ""}` });
