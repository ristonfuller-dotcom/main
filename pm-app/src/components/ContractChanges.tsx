import { date, money } from "@/lib/format";

export type ContractChange = { number: number; title: string; description: string | null; sub_change: number | string; approved_at: string | null };

/** Total of the change orders on a contract. */
export const changesTotal = (rows: ContractChange[]) => Math.round(rows.reduce((s, r) => s + Number(r.sub_change), 0) * 100) / 100;

/** Original price, each change order, and the price now. Shown to staff and to the sub. */
export function ContractChanges({ amount, rows, children }: { amount: number; rows: ContractChange[]; children?: React.ReactNode }) {
  const total = changesTotal(rows);
  if (!rows.length && !children) return null;
  return (
    <section className="card stack no-print" id="change-orders">
      <h2 style={{ margin: 0 }}>Change orders</h2>
      {rows.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>#</th><th>What for</th><th>Approved</th><th className="num">Amount</th></tr>
            </thead>
            <tbody>
              <tr><td /><td>Original contract</td><td /><td className="num">{money(amount - total)}</td></tr>
              {rows.map((r) => (
                <tr key={r.number}>
                  <td>{r.number}</td>
                  <td>{r.title}{r.description ? <div className="small muted">{r.description}</div> : null}</td>
                  <td>{r.approved_at ? date(r.approved_at) : ""}</td>
                  <td className="num">{Number(r.sub_change) > 0 ? "+" : ""}{money(Number(r.sub_change))}</td>
                </tr>
              ))}
              <tr><td /><td><strong>Contract now</strong></td><td /><td className="num"><strong>{money(amount)}</strong></td></tr>
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>None yet.</p>
      )}
      {children}
    </section>
  );
}
