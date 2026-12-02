import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOwner } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { checkStatement } from "@/lib/bank/parse";
import { candidatesFor, LABELS, type BankLine } from "@/lib/bank/match";
import { KIND_LABEL, loadBookItems } from "@/lib/bank/book";
import { clearLine, deleteLine, deleteStatement, labelLine, matchLine, reconcile, reopen, runMatching, saveLine, saveStatement } from "../actions";

export const metadata = { title: "Bank statement" };

type Line = { id: string; line_date: string; description: string; amount: number; check_no: string | null; match_kind: string | null; match_id: string | null; label: string | null; note: string | null; matched_how: string | null };
type SP = { error?: string; loaded?: string; note?: string; matched?: string; done?: string; show?: string };

const signed = (n: number) => (n < 0 ? `−${money(-n)}` : money(n));

export default async function StatementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  await requireOwner();
  const { id } = await params;
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: st } = await supabase.from("bank_statements").select("*").eq("id", id).maybeSingle();
  if (!st) notFound();
  const [{ data: acct }, { data: prevRows }, { data: rows }] = await Promise.all([
    supabase.from("bank_accounts").select("*").eq("id", st.account_id as string).maybeSingle(),
    supabase.from("bank_statements").select("closing_balance, period_end").eq("account_id", st.account_id as string).lte("period_end", st.period_end as string).neq("id", id).order("period_end", { ascending: false }).limit(1),
    supabase.from("bank_lines").select("*").eq("statement_id", id).order("line_date").order("sort"),
  ]);
  const lines = ((rows ?? []) as Line[]).map((l) => ({ ...l, amount: Number(l.amount) }));
  const prevClosing = prevRows?.[0] ? Number(prevRows[0].closing_balance) : acct?.opening_balance !== null && acct?.opening_balance !== undefined ? Number(acct.opening_balance) : null;
  const checks = checkStatement({
    opening: Number(st.opening_balance),
    closing: Number(st.closing_balance),
    lines,
    depositsTotal: st.deposits_total === null ? null : Number(st.deposits_total),
    withdrawalsTotal: st.withdrawals_total === null ? null : Number(st.withdrawals_total),
    prevClosing,
  });
  const locked = st.status === "reconciled";

  const { items, used } = await loadBookItems(supabase);
  const byKey = new Map(items.map((i) => [i.kind + i.id, i]));
  const free = items.filter((i) => !used.has(i.kind + i.id));
  const matched = lines.filter((l) => l.match_id).length;
  const labeled = lines.filter((l) => !l.match_id && l.label).length;
  const left = lines.length - matched - labeled;
  const showAll = sp.show === "all" || left === 0;
  const visible = showAll ? lines : lines.filter((l) => !l.match_id && !l.label);
  const allOk = checks.every((c) => c.ok);

  const start = String(st.period_start);
  const end = String(st.period_end);
  const back90 = new Date(Date.parse(start) - 90 * 86400000).toISOString().slice(0, 10);
  const outstanding = free
    .filter((i) => i.kind !== "cost_entry" && i.date <= end && i.date >= back90)
    .sort((a, b) => a.date.localeCompare(b.date));

  const hid = (lineId?: string) => (
    <><input type="hidden" name="statement_id" value={id} />{lineId && <input type="hidden" name="line_id" value={lineId} />}</>
  );

  return (
    <>
      <div className="crumbs no-print"><Link href="/bank">Bank</Link> / {acct?.name as string}</div>
      <div className="page-head">
        <h1>{date(start)} to {date(end)}</h1>
        <span className={`badge ${locked ? "approved" : "open"}`}>{locked ? `Reconciled${st.reconciled_by_name ? ` by ${st.reconciled_by_name}` : ""}` : "Open"}</span>
      </div>
      {sp.error && <p className="error">{sp.error}</p>}
      {sp.note && <p className="notice">{sp.note}</p>}
      {sp.loaded && <p className="success">Loaded {lines.length} lines. {matched} matched and {labeled} labeled automatically.</p>}
      {sp.matched !== undefined && <p className="success">Matched {sp.matched} more.</p>}
      {sp.done && <p className="success">Reconciled. This month is locked.</p>}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>The math</h2>
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.label} className={c.ok ? "ok" : "bad"}>
              <strong>{c.ok ? "✓" : "✗"} {c.label}</strong> <span className="small">{c.detail}</span>
            </li>
          ))}
          {prevClosing === null && <li className="small muted">First statement for this account, so there&apos;s no earlier month to chain to.</li>}
        </ul>
        <div className="stats" style={{ marginTop: "0.75rem" }}>
          <div className="stat"><div className="label">Opening</div><div className="value">{money(st.opening_balance as number)}</div></div>
          <div className="stat"><div className="label">Closing</div><div className="value">{money(st.closing_balance as number)}</div></div>
          <div className="stat"><div className="label">Matched</div><div className="value">{matched}</div></div>
          <div className="stat"><div className="label">Labeled</div><div className="value">{labeled}</div></div>
          <div className="stat"><div className="label">Left to do</div><div className="value">{left}</div></div>
        </div>
        <div className="row" style={{ marginTop: "0.75rem" }}>
          {!locked && (
            <>
              <form action={runMatching}>{hid()}<button className="btn">Match again</button></form>
              <form action={reconcile}>{hid()}<button className="btn primary" disabled={!allOk || left > 0} title={!allOk ? "Fix the math first" : left ? "Some lines still need a match or label" : ""}>Mark reconciled</button></form>
            </>
          )}
          {locked && <form action={reopen}>{hid()}<button className="btn">Reopen this month</button></form>}
        </div>
        {!locked && (
          <details style={{ marginTop: "0.75rem" }}>
            <summary className="small">Fix the statement figures</summary>
            <form action={saveStatement} className="row" style={{ marginTop: 6 }}>
              {hid()}
              <label>From<input type="date" name="period_start" defaultValue={start} /></label>
              <label>To<input type="date" name="period_end" defaultValue={end} /></label>
              <label>Opening<input name="opening" defaultValue={String(st.opening_balance)} style={{ width: 120 }} /></label>
              <label>Closing<input name="closing" defaultValue={String(st.closing_balance)} style={{ width: 120 }} /></label>
              <label>Deposits total<input name="deposits_total" defaultValue={st.deposits_total === null ? "" : String(st.deposits_total)} style={{ width: 120 }} /></label>
              <label>Withdrawals total<input name="withdrawals_total" defaultValue={st.withdrawals_total === null ? "" : String(st.withdrawals_total)} style={{ width: 120 }} /></label>
              <button className="btn small">Save</button>
            </form>
          </details>
        )}
      </section>

      <div className="page-head">
        <h2 style={{ margin: 0 }}>{showAll ? "All lines" : "Lines that need you"}</h2>
        {left > 0 && <Link className="btn small" href={`/bank/${id}${showAll ? "" : "?show=all"}`}>{showAll ? "Show only what needs me" : `Show all ${lines.length}`}</Link>}
      </div>
      <section className="card table-wrap">
        {visible.length === 0 ? <p className="muted">Nothing left. Every line is matched or labeled.</p> : (
          <table>
            <thead><tr><th>Date</th><th>Bank says</th><th className="right">Amount</th><th>What it is</th></tr></thead>
            <tbody>
              {visible.map((l) => {
                const bl: BankLine = { id: l.id, date: l.line_date, amount: l.amount, description: l.description, checkNo: l.check_no, matchId: l.match_id, label: l.label };
                const item = l.match_id ? byKey.get(l.match_kind! + l.match_id) : null;
                const sugg = !l.match_id && !l.label ? candidatesFor(bl, free).slice(0, 3) : [];
                const sameAmount = !l.match_id && !l.label
                  ? free.filter((i) => Math.abs(Math.round(i.amount * 100)) === Math.abs(Math.round(l.amount * 100)) && !sugg.some((s) => s.item === i))
                  : [];
                return (
                  <tr key={l.id}>
                    <td className="nowrap">{date(l.line_date)}</td>
                    <td>
                      {l.description}{l.check_no && !/check/i.test(l.description) ? ` (check ${l.check_no})` : ""}
                      {!locked && (
                        <details>
                          <summary className="small muted">Edit</summary>
                          <form action={saveLine} className="row" style={{ marginTop: 4 }}>
                            {hid(l.id)}
                            <input type="date" name="line_date" defaultValue={l.line_date} aria-label="Date" />
                            <input name="description" defaultValue={l.description} aria-label="Description" />
                            <input name="amount" defaultValue={String(l.amount)} style={{ width: 110 }} aria-label="Amount" />
                            <input name="check_no" defaultValue={l.check_no ?? ""} placeholder="Check #" style={{ width: 80 }} aria-label="Check number" />
                            <button className="btn small">Save</button>
                          </form>
                          <form action={deleteLine}>{hid(l.id)}<button className="btn small danger">Delete line</button></form>
                        </details>
                      )}
                    </td>
                    <td className={`right nowrap${l.amount < 0 ? "" : " good"}`}>{signed(l.amount)}</td>
                    <td>
                      {item || l.match_id ? (
                        <div className="row">
                          <span>✓ <span className="small muted">{KIND_LABEL[l.match_kind as keyof typeof KIND_LABEL]}:</span> {item ? `${item.label} (${date(item.date)})` : "a record that was since deleted"}</span>
                          {l.matched_how === "auto" && <span className="badge sent">auto</span>}
                          {!locked && <form action={clearLine}>{hid(l.id)}<button className="btn small">Undo</button></form>}
                        </div>
                      ) : l.label ? (
                        <div className="row">
                          <span>✓ {l.label}{l.note ? <span className="small muted"> · {l.note}</span> : null}</span>
                          {l.matched_how === "auto" && <span className="badge sent">auto</span>}
                          {!locked && <form action={clearLine}>{hid(l.id)}<button className="btn small">Undo</button></form>}
                        </div>
                      ) : (
                        <div className="stack" style={{ gap: 6 }}>
                          {sugg.map((c) => (
                            <form key={c.item.kind + c.item.id} action={matchLine} className="row">
                              {hid(l.id)}
                              <input type="hidden" name="pick" value={`${c.item.kind}:${c.item.id}`} />
                              <input type="hidden" name="how" value="accepted" />
                              <span className="small">Looks like <strong>{c.item.label}</strong> ({date(c.item.date)}{c.days ? `, ${Math.abs(c.days)} day${Math.abs(c.days) === 1 ? "" : "s"} ${c.days > 0 ? "later" : "earlier"}` : ""})</span>
                              <button className="btn small primary">Yes</button>
                            </form>
                          ))}
                          {sameAmount.length > 0 && (
                            <form action={matchLine} className="row">
                              {hid(l.id)}
                              <select name="pick" aria-label="Match to" defaultValue="">
                                <option value="" disabled>Other records for {money(Math.abs(l.amount))}…</option>
                                {sameAmount.map((i) => <option key={i.kind + i.id} value={`${i.kind}:${i.id}`}>{date(i.date)} · {i.label}</option>)}
                              </select>
                              <button className="btn small">Match</button>
                            </form>
                          )}
                          {sugg.length === 0 && sameAmount.length === 0 && <span className="small muted">Nothing in the app for this amount.</span>}
                          <form action={labelLine} className="row">
                            {hid(l.id)}
                            <select name="label" aria-label="Label" defaultValue="">
                              <option value="" disabled>Label it…</option>
                              {LABELS.map((x) => <option key={x}>{x}</option>)}
                            </select>
                            <input name="note" placeholder="Note (optional)" aria-label="Note" style={{ width: 140 }} />
                            <button className="btn small">Save</button>
                          </form>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {!locked && (
          <details style={{ marginTop: "0.75rem" }}>
            <summary className="small">Add a line the reader missed</summary>
            <form action={saveLine} className="row" style={{ marginTop: 6 }}>
              {hid()}
              <input type="date" name="line_date" defaultValue={end} aria-label="Date" required />
              <input name="description" placeholder="Description" aria-label="Description" />
              <input name="amount" placeholder="Amount (minus for money out)" aria-label="Amount" required />
              <input name="check_no" placeholder="Check #" style={{ width: 80 }} aria-label="Check number" />
              <button className="btn small">Add line</button>
            </form>
          </details>
        )}
      </section>

      {outstanding.length > 0 && (
        <>
          <h2>In your records, not on the bank yet</h2>
          <p className="small muted">Checks that haven&apos;t cleared, deposits in transit, or things paid from a different account. They should show up on a later statement.</p>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Date</th><th>What</th><th className="right">Amount</th></tr></thead>
              <tbody>
                {outstanding.map((i) => (
                  <tr key={i.kind + i.id}>
                    <td className="nowrap">{date(i.date)}</td>
                    <td><span className="small muted">{KIND_LABEL[i.kind]}:</span> {i.label}</td>
                    <td className="right nowrap">{signed(i.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      {!locked && (
        <details className="card">
          <summary className="small">Delete this statement</summary>
          <form action={deleteStatement} style={{ marginTop: 6 }}>
            {hid()}
            <p className="small">Removes it and all its matches, so you can load it again.</p>
            <button className="btn small danger">Delete statement</button>
          </form>
        </details>
      )}
    </>
  );
}
