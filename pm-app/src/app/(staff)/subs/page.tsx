import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { money, todayLocal } from "@/lib/format";
import { loadScorecardData, scorecards } from "@/lib/scorecard";
import { Grade } from "@/components/Scorecard";
import { ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { saveSub } from "./actions";

export const metadata = { title: "Subs" };

type Sub = { id: string; name: string; trade: string | null; contact_name: string | null; email: string | null; phone: string | null };

export default async function SubsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const supabase = await createClient();
  const [{ data: subs }, { data: contracts }, { data: invoices }, { data: logins }, scData] = await Promise.all([
    supabase.from("subs").select("id, name, trade, contact_name, email, phone").order("name"),
    supabase.from("subcontracts").select("id, sub_id, project_id, title, amount"),
    supabase.from("sub_invoices").select("*").order("invoice_date", { ascending: false }),
    supabase.from("profiles").select("sub_id").eq("role", "sub"),
    loadScorecardData(supabase),
  ]);
  const cards = new Map(scorecards(scData, todayLocal(), todayLocal(30)).map((c) => [c.sub.id, c]));
  const list = (subs ?? []) as Sub[];
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const loggedIn = new Set((logins ?? []).map((l) => l.sub_id as string));
  const waiting = inv.filter((i) => i.status === "submitted" || i.status === "approved");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Subs</h1>
          <div className="small muted">Your subs, what they&apos;re owed, and their paperwork. Invoices are on Bills.</div>
        </div>
        <div className="row">
          <Link className="btn primary" href="/subs/scorecard">Scorecard by trade</Link>
          <Link className="btn" href="/subs/paperwork">Paperwork report</Link>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      {waiting.length > 0 && (
        <p className="notice">
          {waiting.filter((w) => w.status === "submitted").length} invoice(s) to approve and {waiting.filter((w) => w.status === "approved").length} to pay.{" "}
          <Link href="/bills">Go to Bills</Link>
        </p>
      )}

      <h2>All subs</h2>
      <section className="card table-wrap">
        {list.length === 0 ? (
          <p className="muted">No subs yet. Add one below.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Grade</th>
                <th>Name</th>
                <th>Trade</th>
                <th>Contact</th>
                <th className="right">Contracts</th>
                <th className="right">Billed</th>
                <th className="right">Paid</th>
                <th className="right">Left to bill</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => {
                const l = ledger(
                  cs.filter((c) => c.sub_id === s.id),
                  inv.filter((i) => i.sub_id === s.id),
                );
                return (
                  <tr key={s.id}>
                    <td>{cards.get(s.id) ? <Link href={`/subs/${s.id}`} aria-label="Scorecard"><Grade s={cards.get(s.id)!} small /></Link> : null}</td>
                    <td>
                      <Link href={`/subs/${s.id}`}>{s.name}</Link>
                      {loggedIn.has(s.id) && <span className="small muted"> · has logged in</span>}
                    </td>
                    <td>{s.trade ?? "—"}</td>
                    <td className="small">
                      {[s.contact_name, s.email, s.phone].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="right">{money(l.contract)}</td>
                    <td className="right">{money(l.billed)}</td>
                    <td className="right">{money(l.paid)}</td>
                    <td className="right">{money(l.remaining)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <form action={saveSub} className="card stack">
        <h2 style={{ margin: 0 }}>Add a sub</h2>
        <div className="form-grid">
          <label>Company name<input name="name" required /></label>
          <label>Trade<input name="trade" placeholder="e.g. Plumbing" /></label>
          <label>Contact person<input name="contact_name" /></label>
          <label>Email<input name="email" type="email" /></label>
          <label>Phone<input name="phone" /></label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          With an email, the sub can sign in with that address to see the scopes you invite them to, send bids and
          invoices, and see their own ledger. They never see your budget or other subs&apos; prices.
        </p>
        <div>
          <button className="btn primary">Add sub</button>
        </div>
      </form>
    </>
  );
}
