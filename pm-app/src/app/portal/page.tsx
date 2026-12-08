import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { ESTIMATE_STATUS_LABEL, PROJECT_STATUS_LABEL, date, money, type ProjectStatus } from "@/lib/format";

export const metadata = { title: "My projects" };

type Row = {
  id: string;
  name: string;
  address: string | null;
  status: ProjectStatus;
  contract_price: number | null;
  estimates: { id: string; title: string; version: number; status: string; sent_at: string | null }[];
};

export default async function PortalHome() {
  const supabase = await createClient();
  // Row-level security limits this to the signed-in client's own projects and sent estimates.
  const { data } = await supabase
    .from("projects")
    .select("id, name, address, status, contract_price, estimates(id, title, version, status, sent_at)")
    .order("created_at", { ascending: false });
  const projects = (data ?? []) as Row[];
  const [{ data: coData }, { data: invData }, { data: selData }, { data: taskData }] = await Promise.all([
    supabase.rpc("client_change_orders"),
    supabase.from("client_invoices").select("id, project_id, number, invoice_date, due_date, status").order("number"),
    supabase.from("selections").select("project_id, status"),
    supabase.from("schedule_tasks").select("id, project_id, name, start_date, end_date, status").order("start_date"),
  ]);
  const sels = (selData ?? []) as { project_id: string; status: string }[];
  const tasks = (taskData ?? []) as { id: string; project_id: string; name: string; start_date: string | null; end_date: string | null; status: string }[];
  const cos = (coData as { id: string; project_id: string; number: number; title: string; price_change: number; status: string }[] | null) ?? [];
  const invs = (invData ?? []) as { id: string; project_id: string; number: number; invoice_date: string; due_date: string | null; status: string }[];
  const invIds = invs.map((i) => i.id);
  const [{ data: invLines }, { data: invPays }] = invIds.length
    ? await Promise.all([
        supabase.from("client_invoice_lines").select("invoice_id, amount").in("invoice_id", invIds),
        supabase.from("client_payments").select("invoice_id, amount").in("invoice_id", invIds),
      ])
    : [{ data: [] }, { data: [] }];
  const sumFor = (rows: { invoice_id: string; amount: number }[] | null, invId: string) =>
    (rows ?? []).filter((r) => r.invoice_id === invId).reduce((s, r) => s + Number(r.amount), 0);

  return (
    <>
      <h1>My projects</h1>
      {projects.length === 0 ? <p className="muted">Nothing here yet. Your contractor will send you an estimate.</p> : null}
      {projects.map((p) => (
        <section key={p.id} className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <div>
              <h2 style={{ marginBottom: 0 }}>{p.name}</h2>
              {p.address ? <div className="small muted">{p.address}</div> : null}
            </div>
            <div className="right">
              <span className={`badge ${p.status}`}>{PROJECT_STATUS_LABEL[p.status]}</span>
              {p.contract_price ? <div className="small">Contract {money(p.contract_price)}</div> : null}
            </div>
          </div>
          {p.estimates.length ? (
            <table style={{ marginTop: "0.75rem" }}>
              <tbody>
                {[...p.estimates]
                  .sort((a, b) => b.version - a.version)
                  .map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/portal/estimates/${e.id}`}>{e.title}</Link>{" "}
                        <span className="small muted">v{e.version}</span>
                      </td>
                      <td>
                        <span className={`badge ${e.status}`}>
                          {e.status === "sent" || e.status === "viewed" ? "Ready to sign" : ESTIMATE_STATUS_LABEL[e.status]}
                        </span>
                      </td>
                      <td className="small muted hide-sm">{date(e.sent_at)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          ) : (
            <p className="small muted" style={{ marginTop: "0.5rem" }}>
              No estimates yet.
            </p>
          )}
          {sels.some((x) => x.project_id === p.id) && (() => {
            const mine = sels.filter((x) => x.project_id === p.id);
            const waiting = mine.filter((x) => x.status === "open").length;
            return (
              <p style={{ marginBottom: 0 }}>
                <Link href={`/portal/selections/${p.id}`}>Selections</Link>{" "}
                <span className={`badge ${waiting ? "open" : "approved"}`}>{waiting ? `${waiting} waiting on you` : "All picked"}</span>
              </p>
            );
          })()}
          {tasks.some((t) => t.project_id === p.id && t.status !== "done") && (
            <>
              <h3 style={{ marginBottom: 0 }}>Coming up</h3>
              <table>
                <tbody>
                  {tasks.filter((t) => t.project_id === p.id && t.status !== "done").slice(0, 6).map((t) => (
                    <tr key={t.id}>
                      <td>{t.name}</td>
                      <td className="small muted nowrap">{t.start_date ? `${date(t.start_date)} to ${date(t.end_date)}` : "Dates to be set"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {cos.some((c) => c.project_id === p.id) && (
            <>
              <h3 style={{ marginBottom: 0 }}>Change orders</h3>
              <table>
                <tbody>
                  {cos.filter((c) => c.project_id === p.id).map((c) => (
                    <tr key={c.id}>
                      <td><Link href={`/portal/change-orders/${c.id}`}>#{c.number} {c.title}</Link></td>
                      <td className="right">{money(c.price_change)}</td>
                      <td><span className={`badge ${c.status === "approved" ? "signed" : c.status === "sent" ? "sent" : "declined"}`}>{c.status === "sent" ? "Needs your approval" : c.status === "approved" ? "Approved" : c.status === "declined" ? "Declined" : "Cancelled"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {invs.some((i) => i.project_id === p.id) && (
            <>
              <h3 style={{ marginBottom: 0 }}>Invoices</h3>
              <table>
                <tbody>
                  {invs.filter((i) => i.project_id === p.id && i.status !== "void").map((i) => {
                    const bal = sumFor(invLines as never, i.id) - sumFor(invPays as never, i.id);
                    return (
                      <tr key={i.id}>
                        <td><Link href={`/portal/invoices/${i.id}`}>Invoice #{i.number}</Link> <span className="small muted">{date(i.invoice_date)}</span></td>
                        <td className="right">{bal > 0 ? `${money(bal)} due${i.due_date ? ` ${date(i.due_date)}` : ""}` : "Paid"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </section>
      ))}
    </>
  );
}
