import { money } from "@/lib/format";
import type { SubInvoice } from "@/lib/subs";

/** One line on a bill with extra work: how it splits, or what was taken off. */
export function ExtraNote({ i }: { i: Pick<SubInvoice, "amount" | "status" | "extra_amount" | "extra_reason" | "extra_denied_amount" | "extra_denied_reason"> }) {
  const extra = Number(i.extra_amount ?? 0);
  if (i.extra_denied_amount) {
    return <div className="small">Extra work not approved: <strong>{money(i.extra_denied_amount)}</strong> taken off{i.extra_reason ? ` (${i.extra_reason})` : ""}. Reason: {i.extra_denied_reason}</div>;
  }
  if (extra <= 0) return null;
  return (
    <div className="small">
      {Number(i.amount) > extra ? `${money(Number(i.amount) - extra)} contract + ` : ""}
      <strong>{money(extra)} extra work</strong>: {i.extra_reason}
    </div>
  );
}
