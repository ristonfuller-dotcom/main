import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { round2 } from "@/lib/estimate-math";
import { INV_BADGE, INV_STATUS_LABEL, loadInvoices } from "@/lib/invoices";
import { createInvoice } from "../../invoice-actions";
import { ProjectTabs } from "../ProjectTabs";

export const metadata = { title: "Client invoices" };

export default async function InvoicesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, client_id, contract_price").eq("id", id).maybeSingle();
  if (!project) notFound();
  const { invoices, billed, received, billedCoIds } = await loadInvoices(supabase, id);
  const { data: cos } = await supabase.from("change_orders").select("id, price_change").eq("project_id", id).eq("status", "approved");
  const unbilledCos = (cos ?? []).filter((c) => !billedCoIds.has(c.id as string) && Number(c.price_change) !== 0);
  const contract = Number(project.contract_price ?? 0);

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link>
      </div>
      <div className="page-head">
        <h1>Client invoices</h1>
        <form action={createInvoice}>
          <input type="hidden" name="project_id" value={id} />
          <button className="btn primary">New invoice</button>
        </form>
      </div>
      <ProjectTabs id={id} active="invoices" />
      {error && <p className="error">{error}</p>}
      {!project.client_id && (
        <p className="notice">This is an in-house job with no client. Use Draws for lender billing; invoices here are for clients.</p>
      )}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contract (with change orders)</div><div className="value">{money(contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(billed)}</div></div>
        <div className="stat"><div className="label">Received</div><div className="value">{money(received)}</div></div>
        <div className="stat"><div className="label">Owed to you</div><div className="value">{money(round2(billed - received))}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(round2(contract - billed))}</div></div>
      </div>
      {unbilledCos.length > 0 && (
        <p className="notice">{unbilledCos.length} approved change order{unbilledCos.length > 1 ? "s are" : " is"} not billed yet. Open a draft invoice to add {unbilledCos.length > 1 ? "them" : "it"}.</p>
      )}

      <section className="card table-wrap">
        {invoices.length === 0 ? (
          <p className="muted">No invoices yet.</p>
        ) : (
          <table>
            <thead><tr><th>#</th><th>Date</th><th>Due</th><th className="right">Total</th><th className="right">Paid</th><th className="right">Balance</th><th>Status</th></tr></thead>
            <tbody>
              {invoices.map((i) => {
                const late = i.status === "sent" && i.due_date && i.due_date < new Date().toISOString().slice(0, 10);
                return (
                  <tr key={i.id}>
                    <td><Link href={`/projects/${id}/invoices/${i.id}`}>#{i.number}</Link></td>
                    <td className="nowrap">{date(i.invoice_date)}</td>
                    <td className="nowrap" style={late ? { color: "var(--bad)" } : undefined}>{date(i.due_date)}{late ? " (late)" : ""}</td>
                    <td className="right">{money(i.total)}</td>
                    <td className="right">{money(i.paid)}</td>
                    <td className="right">{money(i.balance)}</td>
                    <td><span className={`badge ${INV_BADGE[i.status]}`}>{INV_STATUS_LABEL[i.status]}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
