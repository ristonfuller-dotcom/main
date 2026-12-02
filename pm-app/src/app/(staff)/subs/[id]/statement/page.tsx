import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { INVOICE_STATUS_LABEL, ledger, WAIVER_LABEL, type SubInvoice, type Subcontract } from "@/lib/subs";
import { PrintButton } from "@/components/PrintButton";

export const metadata = { title: "Sub statement" };

/** One page per sub: every contract, change, invoice, payment and what's still owed. */
export default async function SubStatement({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: sub } = await supabase.from("subs").select("*").eq("id", id).maybeSingle();
  if (!sub) notFound();
  const [{ data: contracts }, { data: invoices }, { data: projects }, { data: company }, { data: cos }, { data: waiverDocs }] = await Promise.all([
    supabase.from("subcontracts").select("*").eq("sub_id", id).order("created_at"),
    supabase.from("sub_invoices").select("*").eq("sub_id", id).neq("status", "rejected").order("invoice_date"),
    supabase.from("projects").select("id, name, address"),
    supabase.from("company_settings").select("name, phone, email, address").maybeSingle(),
    supabase.from("change_orders").select("id, number, title, sub_change, subcontract_id, approved_at, status").eq("status", "approved"),
    supabase.from("documents").select("sub_invoice_id").eq("doc_kind", "waiver"),
  ]);
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const job = new Map((projects ?? []).map((p) => [p.id as string, p as { name: string; address: string | null }]));
  const hasWaiverFile = new Set((waiverDocs ?? []).map((d) => d.sub_invoice_id as string));
  const total = ledger(cs, inv);
  const owed = (list: SubInvoice[]) =>
    list.filter((i) => i.status === "approved").reduce((s, i) => s + Number(i.amount) - Number(i.retainage_held ?? 0), 0);

  return (
    <div className="statement">
      <div className="crumbs no-print"><Link href="/subs">Subs</Link> / <Link href={`/subs/${id}`}>{sub.name as string}</Link></div>
      <div className="page-head">
        <div>
          <div className="small muted">{company?.name as string}</div>
          <h1 style={{ margin: 0 }}>Statement for {sub.name as string}</h1>
          <div className="small muted">As of {date(todayLocal())}</div>
        </div>
        <div className="no-print"><PrintButton /></div>
      </div>

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Total contracts</div><div className="value">{money(total.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(total.billed)}</div></div>
        <div className="stat"><div className="label">Paid to you</div><div className="value">{money(total.paid)}</div></div>
        <div className="stat"><div className="label">Approved, not paid yet</div><div className="value">{money(owed(inv))}</div></div>
        {total.retainageHeld > 0 && <div className="stat"><div className="label">Retainage held</div><div className="value">{money(total.retainageHeld)}</div></div>}
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(total.remaining)}</div></div>
      </div>

      {cs.map((c) => {
        const ci = inv.filter((i) => i.subcontract_id === c.id);
        const l = ledger([c], ci);
        const changes = (cos ?? []).filter((x) => x.subcontract_id === c.id && Number(x.sub_change) !== 0);
        const original = Number(c.amount) - changes.reduce((s, x) => s + Number(x.sub_change), 0);
        return (
          <section key={c.id} className="card stack" style={{ breakInside: "avoid" }}>
            <h2 style={{ margin: 0 }}>{job.get(c.project_id)?.name}: {c.title}</h2>
            <table>
              <tbody>
                <tr><td>Original contract</td><td className="right">{money(original)}</td></tr>
                {changes.map((x) => (
                  <tr key={x.id as string}><td className="small">Change order #{x.number as number} {x.title as string} ({date(x.approved_at as string)})</td><td className="right">{money(x.sub_change as number)}</td></tr>
                ))}
                <tr><td><strong>Contract now</strong></td><td className="right"><strong>{money(l.contract)}</strong></td></tr>
              </tbody>
            </table>
            {ci.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Date</th><th>Invoice</th><th className="right">Amount</th>{l.retainageHeld > 0 || ci.some((i) => Number(i.retainage_held) > 0) ? <th className="right">Held</th> : null}<th>Status</th><th>Waiver</th></tr></thead>
                  <tbody>
                    {ci.map((i) => (
                      <tr key={i.id}>
                        <td className="nowrap">{date(i.invoice_date)}</td>
                        <td>{i.is_retainage_release ? "Retainage release" : (i.invoice_no ?? "—")}{i.description && !i.is_retainage_release ? <div className="small muted">{i.description}</div> : null}</td>
                        <td className="right">{money(i.amount)}</td>
                        {l.retainageHeld > 0 || ci.some((x) => Number(x.retainage_held) > 0) ? <td className="right">{Number(i.retainage_held) ? money(i.retainage_held) : ""}</td> : null}
                        <td>{INVOICE_STATUS_LABEL[i.status]}{i.status === "paid" && i.paid_date ? ` ${date(i.paid_date)}` : ""}</td>
                        <td className="small">{i.waiver_status && i.waiver_status !== "none" ? WAIVER_LABEL[i.waiver_status] : hasWaiverFile.has(i.id) ? "On file" : i.is_retainage_release ? "" : "Missing"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <table>
              <tbody>
                <tr><td>Billed</td><td className="right">{money(l.billed)}</td></tr>
                <tr><td>Paid</td><td className="right">{money(l.paid)}</td></tr>
                {l.retainageHeld > 0 && <tr><td>Retainage held</td><td className="right">{money(l.retainageHeld)}</td></tr>}
                <tr><td>Approved, not paid yet</td><td className="right">{money(owed(ci))}</td></tr>
                <tr><td><strong>Left to bill</strong></td><td className="right"><strong>{money(l.remaining)}</strong></td></tr>
              </tbody>
            </table>
          </section>
        );
      })}
      <p className="small muted">Questions about this statement? {[company?.phone, company?.email].filter(Boolean).join(" · ")}</p>
    </div>
  );
}
