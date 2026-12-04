import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { ledgerRows, vendorKey, type CostRow, type SubInvoiceRow } from "@/lib/vendors";

export const metadata = { title: "Vendor ledger" };

const STATUS: Record<string, string> = { submitted: "To approve", approved: "To pay", paid: "Paid" };

export default async function VendorLedgerPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ job?: string }>;
}) {
  const key = vendorKey(decodeURIComponent((await params).key));
  const { job } = await searchParams;
  const supabase = await createClient();
  const [{ data: costs }, { data: subs }, { data: projects }] = await Promise.all([
    supabase.from("cost_entries").select("id, project_id, vendor, invoice_no, entry_date, account, category, description, amount, source, payment_no, payment_date, unpaid"),
    supabase.from("subs").select("id, name, contact_name, email, phone, trade, address"),
    supabase.from("projects").select("id, name, address"),
  ]);
  const mine = ((costs ?? []) as CostRow[]).filter((c) => c.vendor && vendorKey(c.vendor) === key);
  const sub = (subs ?? []).find((s) => vendorKey(s.name as string) === key) as
    | { id: string; name: string; contact_name: string | null; email: string | null; phone: string | null; trade: string | null; address: string | null }
    | undefined;
  const { data: invoices } = sub
    ? await supabase
        .from("sub_invoices")
        .select("id, sub_id, project_id, invoice_no, invoice_date, amount, description, status, paid_date, paid_ref")
        .eq("sub_id", sub.id)
    : { data: [] };
  if (!mine.length && !sub) notFound();

  const name = sub?.name ?? mine[0]?.vendor?.trim() ?? key;
  const jobName = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const all = ledgerRows(mine, (invoices ?? []) as SubInvoiceRow[]);
  const rows = job ? all.filter((r) => r.projectId === job) : all;
  const jobsHere = [...new Set(all.map((r) => r.projectId))].sort((a, b) => (jobName.get(a) ?? "").localeCompare(jobName.get(b) ?? ""));
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const unpaid = rows.reduce((s, r) => s + (r.unpaid ?? 0), 0);
  const unknown = rows.some((r) => r.unpaid === null);
  const here = `/vendors/${encodeURIComponent(key)}`;

  return (
    <>
      <div className="crumbs">
        <Link href="/vendors">Vendors</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{name}</h1>
          {sub ? (
            <div className="small stack" style={{ gap: 2, marginTop: 4 }}>
              {sub.address ? <div style={{ whiteSpace: "pre-line" }}>📍 {sub.address}</div> : null}
              {sub.phone ? <div>📞 <a href={`tel:${sub.phone}`}>{sub.phone}</a></div> : null}
              {sub.email ? <div>✉️ <a href={`mailto:${sub.email}`}>{sub.email}</a></div> : null}
              <div className="muted">{[sub.trade, sub.contact_name].filter(Boolean).join(" · ")}</div>
              {!sub.address || !sub.phone ? (
                <div className="muted">
                  <Link href={`/subs/${sub.id}`}>Add {[!sub.address && "address", !sub.phone && "phone"].filter(Boolean).join(" and ")}</Link>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="muted small">From your Yardi imports. Add them under Subs to keep their address and phone here.</div>
          )}
        </div>
        {sub ? <Link className="btn" href={`/subs/${sub.id}`}>Sub page</Link> : null}
      </div>

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Bills</div><div className="value">{rows.length}</div></div>
        <div className="stat"><div className="label">Total</div><div className="value">{money(total)}</div></div>
        <div className="stat"><div className="label">Unpaid</div><div className="value">{money(unpaid)}</div></div>
      </div>

      {jobsHere.length > 1 ? (
        <form className="row" style={{ marginBottom: "0.75rem" }}>
          <select name="job" defaultValue={job ?? ""} aria-label="Job">
            <option value="">All jobs</option>
            {jobsHere.map((id) => <option key={id} value={id}>{jobName.get(id) ?? "Job"}</option>)}
          </select>
          <button className="btn small">Show</button>
          {job ? <Link className="small" href={here}>All jobs</Link> : null}
        </form>
      ) : null}

      <section className="card table-wrap">
        {rows.length === 0 ? (
          <p className="muted">No bills from {name} yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Invoice #</th>
                <th>Invoice date</th>
                <th>Job</th>
                <th>Account</th>
                <th className="right">Amount</th>
                <th className="right">Unpaid</th>
                <th>Check #</th>
                <th>Check date</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="nowrap">{r.invoiceNo || "—"}</td>
                  <td className="nowrap">{date(r.date)}</td>
                  <td><Link href={`/projects/${r.projectId}`}>{jobName.get(r.projectId) ?? "Job"}</Link></td>
                  <td>{r.account}</td>
                  <td className="right nowrap">{money(r.amount)}</td>
                  <td className="right nowrap">{r.unpaid === null ? "—" : money(r.unpaid)}</td>
                  <td className="nowrap">{r.checkNo || (r.status && r.status !== "paid" ? <span className="badge punch_list">{STATUS[r.status] ?? r.status}</span> : "—")}</td>
                  <td className="nowrap">{r.checkDate ? date(r.checkDate) : "—"}</td>
                  <td className="small">{r.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {unknown ? (
        <p className="small muted">
          &quot;—&quot; under Unpaid, Check # or Check date means the Yardi import didn&apos;t bring that in. Import the Payee Ledger
          again to fill it in.
        </p>
      ) : null}
    </>
  );
}
