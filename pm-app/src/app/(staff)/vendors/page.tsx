import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { vendorList, type CostRow, type SubInvoiceRow } from "@/lib/vendors";

export const metadata = { title: "Vendors" };

export default async function VendorsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const supabase = await createClient();
  const [{ data: costs }, { data: subs }, { data: invoices }] = await Promise.all([
    supabase.from("cost_entries").select("id, project_id, vendor, invoice_no, entry_date, account, category, description, amount, source, payment_no, payment_date, unpaid"),
    supabase.from("subs").select("id, name"),
    supabase.from("sub_invoices").select("id, sub_id, project_id, invoice_no, invoice_date, amount, description, status, paid_date, paid_ref"),
  ]);
  const all = vendorList((costs ?? []) as CostRow[], (subs ?? []) as { id: string; name: string }[], (invoices ?? []) as SubInvoiceRow[]);
  const needle = (q ?? "").trim().toLowerCase();
  const list = needle ? all.filter((v) => v.key.includes(needle)) : all;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Vendors</h1>
          <div className="muted small">Every vendor and sub you&apos;ve paid. Click one to see all their bills on every job.</div>
        </div>
      </div>
      <form className="row" style={{ marginBottom: "0.75rem" }}>
        <input name="q" defaultValue={q ?? ""} placeholder="Search vendors" aria-label="Search vendors" style={{ flex: 1, maxWidth: 360 }} />
        <button className="btn">Search</button>
        {needle ? <Link href="/vendors" className="small">Show all</Link> : null}
      </form>
      <section className="card table-wrap">
        {list.length === 0 ? (
          <p className="muted">{needle ? "No vendor matches that." : "No vendors yet. They show up here once you import a Yardi ledger or subs send invoices."}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Vendor</th>
                <th className="right">Bills</th>
                <th className="right">Total</th>
                <th className="right">Unpaid</th>
                <th>Last bill</th>
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.key}>
                  <td>
                    <Link href={`/vendors/${encodeURIComponent(v.key)}`}>{v.name}</Link>
                    {v.subId ? <span className="badge signed" style={{ marginLeft: 6 }}>Sub</span> : null}
                  </td>
                  <td className="right">{v.bills}</td>
                  <td className="right nowrap">{money(v.total)}</td>
                  <td className="right nowrap">{v.unpaid > 0 ? money(v.unpaid) : "—"}</td>
                  <td className="nowrap">{date(v.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
