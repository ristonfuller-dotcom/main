import { money } from "@/lib/format";
import type { MoneyBox } from "@/lib/owner-portal";

/** The owner's contract money: contract and approved changes, plus billed and paid once there's an invoice. */
export function OwnerMoney({ m, signedNote, proposed }: { m: MoneyBox; signedNote?: string | null; proposed?: number | null }) {
  return (
    <table className="owner-money">
      <tbody>
        {m.current != null ? (
          <>
            <tr><td>Original contract{signedNote ? ` (${signedNote})` : ""}</td><td className="right">{money(m.original)}</td></tr>
            <tr><td>Approved change orders ({m.approvedCount})</td><td className="right">{m.approvedChanges >= 0 ? "+ " : "- "}{money(Math.abs(m.approvedChanges))}</td></tr>
            <tr className="owner-money-total"><td>Contract today</td><td className="right">{money(m.current)}</td></tr>
          </>
        ) : (
          proposed ? (
            <tr className="muted"><td>Contract (waiting on your signature)</td><td className="right">{money(proposed)}</td></tr>
          ) : (
            <tr><td>Contract</td><td className="right muted">Not set yet</td></tr>
          )
        )}
        {m.pendingCount ? (
          <tr className="muted"><td>Waiting on your signature ({m.pendingCount})</td><td className="right">{money(m.pending)}</td></tr>
        ) : null}
        {m.billed || m.paid ? (
          <>
            <tr><td>Billed to date</td><td className="right">{money(m.billed)}</td></tr>
            <tr><td>Paid</td><td className="right good">{money(m.paid)}</td></tr>
            <tr className="owner-money-total"><td>Balance due now</td><td className="right">{money(m.balance)}</td></tr>
            {m.current != null ? (
              <tr className="muted"><td>Left to bill on the contract</td><td className="right">{money(Math.max(0, m.current - m.billed))}</td></tr>
            ) : null}
          </>
        ) : null}
      </tbody>
    </table>
  );
}
