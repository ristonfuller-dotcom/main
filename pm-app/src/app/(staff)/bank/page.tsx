import Link from "next/link";
import { requireOwner } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { addAccount, deleteRegisterBatch, importRegister, uploadStatement } from "./actions";

export const metadata = { title: "Bank" };

type Account = { id: string; name: string; bank: string; last4: string | null; opening_balance: number | null };
type Statement = { id: string; account_id: string; period_start: string; period_end: string; opening_balance: number; closing_balance: number; status: string };

export default async function BankPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireOwner();
  const { error } = await searchParams;
  const supabase = await createClient();
  const [{ data: accts }, { data: sts }, { data: book }] = await Promise.all([
    supabase.from("bank_accounts").select("*").order("created_at"),
    supabase.from("bank_statements").select("id, account_id, period_start, period_end, opening_balance, closing_balance, status").order("period_end", { ascending: false }),
    supabase.from("bank_book_entries").select("import_batch, entry_date, created_at").order("entry_date"),
  ]);
  const accounts = (accts ?? []) as Account[];
  const statements = (sts ?? []) as Statement[];
  const batches = new Map<string, { n: number; from: string; to: string; at: string }>();
  for (const b of (book ?? []) as { import_batch: string | null; entry_date: string; created_at: string }[]) {
    if (!b.import_batch) continue;
    const x = batches.get(b.import_batch) ?? { n: 0, from: b.entry_date, to: b.entry_date, at: b.created_at };
    x.n++;
    if (b.entry_date < x.from) x.from = b.entry_date;
    if (b.entry_date > x.to) x.to = b.entry_date;
    batches.set(b.import_batch, x);
  }
  const statementsFor = (id: string) => statements.filter((s) => s.account_id === id);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bank</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            Drop in each month&apos;s statement. It checks the math to the penny, matches every line to what&apos;s in the app, and leaves you the leftovers.
          </p>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      {accounts.map((a) => {
        const list = statementsFor(a.id);
        const nextOpening = list[0]?.closing_balance ?? a.opening_balance;
        return (
          <section key={a.id} className="card stack">
            <h2 style={{ margin: 0 }}>{a.name} <span className="muted small">{a.bank}{a.last4 ? ` ····${a.last4}` : ""}</span></h2>
            {list.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Month</th><th className="right">Opening</th><th className="right">Closing</th><th>Status</th></tr></thead>
                  <tbody>
                    {list.map((s) => (
                      <tr key={s.id}>
                        <td><Link href={`/bank/${s.id}`}>{date(s.period_start)} to {date(s.period_end)}</Link></td>
                        <td className="right">{money(s.opening_balance)}</td>
                        <td className="right">{money(s.closing_balance)}</td>
                        <td><span className={`badge ${s.status === "reconciled" ? "approved" : "open"}`}>{s.status === "reconciled" ? "Reconciled" : "Open"}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <form action={uploadStatement} className="stack">
              <input type="hidden" name="account_id" value={a.id} />
              <label>Add a statement (Northrim PDF, or CSV / QFX from online banking)
                <input type="file" name="file" accept=".pdf,.csv,.qfx,.ofx,.qbo,.txt,application/pdf,text/csv" required />
              </label>
              <details>
                <summary className="small">If it can&apos;t read the balances or dates, type them here</summary>
                <div className="row" style={{ marginTop: 6 }}>
                  <label>From<input type="date" name="period_start" /></label>
                  <label>To<input type="date" name="period_end" /></label>
                  <label>Opening balance<input name="opening" inputMode="decimal" placeholder={nextOpening !== null && nextOpening !== undefined ? String(nextOpening) : ""} /></label>
                  <label>Closing balance<input name="closing" inputMode="decimal" /></label>
                </div>
              </details>
              <div><button className="btn primary">Load statement</button></div>
            </form>
          </section>
        );
      })}

      <details className="card" open={accounts.length === 0}>
        <summary>Add a bank account</summary>
        <form action={addAccount} className="stack" style={{ marginTop: 8 }}>
          <div className="row">
            <label>Name<input name="name" required placeholder="Construction checking" /></label>
            <label>Bank<input name="bank" defaultValue="Northrim Bank" /></label>
            <label>Last 4 digits<input name="last4" inputMode="numeric" maxLength={4} style={{ width: 90 }} /></label>
          </div>
          <div className="row">
            <label>Starting balance (optional)<input name="opening_balance" inputMode="decimal" /></label>
            <label>as of<input name="opening_date" type="date" /></label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>The starting balance is checked against the first statement you load. After that each month must open where the last one closed.</p>
          <div><button className="btn primary">Add account</button></div>
        </form>
      </details>

      <details className="card">
        <summary>Yardi register (optional, while you&apos;re still on Yardi)</summary>
        <p className="small muted">
          Export the bank register or check register from Yardi to Excel and load it here. Its rows become extra things the statement lines can match,
          for anything that isn&apos;t in this app yet (rent deposits, Yardi-paid bills).
        </p>
        <form action={importRegister} className="row">
          <select name="account_id" aria-label="Account" defaultValue={accounts[0]?.id ?? ""}>
            <option value="">Any account</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input type="file" name="file" accept=".xlsx,.csv" required />
          <button className="btn">Load register</button>
        </form>
        {batches.size > 0 && (
          <table style={{ marginTop: 8 }}>
            <tbody>
              {[...batches.entries()].map(([id, b]) => (
                <tr key={id}>
                  <td className="small">{b.n} rows, {date(b.from)} to {date(b.to)}</td>
                  <td>
                    <form action={deleteRegisterBatch}>
                      <input type="hidden" name="batch" value={id} />
                      <button className="btn small danger">Remove</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>
    </>
  );
}
