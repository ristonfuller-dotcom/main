import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { OwnerMoney } from "@/components/OwnerMoney";

export const metadata = { title: "Invoices" };

export default async function PortalInvoices() {
  const supabase = await createClient();
  const jobs = await loadOwnerJobs(supabase);
  const { data: company } = await supabase.from("company_settings").select("payment_instructions").maybeSingle();
  const howToPay = (company?.payment_instructions as string | null)?.trim();
  return (
    <>
      <h1>Invoices</h1>
      {jobs.map((j) => (
        <section key={j.id} className="card stack">
          <h2 style={{ margin: 0 }}>{j.name}</h2>
          {j.invoices.filter((i) => i.status !== "void").length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>No invoices yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Invoice</th><th>Date</th><th className="right">Amount</th><th className="right">Paid</th><th className="right">Balance</th></tr>
                </thead>
                <tbody>
                  {j.invoices
                    .filter((i) => i.status !== "void")
                    .map((i) => (
                      <tr key={i.id}>
                        <td><Link href={`/portal/invoices/${i.id}`}>Invoice #{i.number}</Link></td>
                        <td className="nowrap">{date(i.invoice_date)}{i.due_date && i.balance > 0 ? <div className="small muted">Due {date(i.due_date)}</div> : null}</td>
                        <td className="right">{money(i.total)}</td>
                        <td className="right">{money(i.paid)}</td>
                        <td className="right">{i.balance > 0 ? <strong>{money(i.balance)}</strong> : <span className="badge signed">Paid</span>}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          <OwnerMoney m={j.money} />
        </section>
      ))}
      {howToPay ? (
        <section className="card">
          <h2>How to pay</h2>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{howToPay}</p>
        </section>
      ) : null}
    </>
  );
}
