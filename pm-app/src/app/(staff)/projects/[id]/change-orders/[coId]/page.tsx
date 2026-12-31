import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { CO_BADGE, CO_STATUS_LABEL, type ChangeOrder } from "@/lib/change-orders";
import { PrintButton } from "@/components/PrintButton";
import { approveChangeOrderInHouse, deleteChangeOrder, saveChangeOrder, sendChangeOrder, setChangeOrderStatus } from "../../../co-actions";
import { ChangeOrderFields } from "../ChangeOrderFields";

export const metadata = { title: "Change order" };

export default async function ChangeOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; coId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id, coId } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const [{ data: project }, { data: row }, { data: company }] = await Promise.all([
    supabase.from("projects").select("id, name, address, client_id, clients(name)").eq("id", id).maybeSingle(),
    supabase.from("change_orders").select("*").eq("id", coId).eq("project_id", id).maybeSingle(),
    supabase.from("company_settings").select("name").single(),
  ]);
  if (!project || !row) notFound();
  const co = row as ChangeOrder;
  const [{ data: lines }, { data: contracts }, { data: subs }] = await Promise.all([
    supabase.from("budget_lines").select("id, name, category").eq("project_id", id).order("sort"),
    supabase.from("subcontracts").select("id, title, sub_id, amount").eq("project_id", id),
    supabase.from("subs").select("id, name"),
  ]);
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const lineLabel = (lines ?? []).find((l) => l.id === co.budget_line_id);
  const contract = (contracts ?? []).find((c) => c.id === co.subcontract_id);
  const hasClient = !!project.client_id;
  const client = (project.clients as unknown as { name: string } | null)?.name;
  const hidden = (
    <>
      <input type="hidden" name="project_id" value={id} />
      <input type="hidden" name="id" value={coId} />
    </>
  );
  const waitingOnSub = co.status === "draft" && !!co.sub_asked_at;
  const open = (co.status === "draft" || co.status === "sent") && !waitingOnSub;

  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> /{" "}
        <Link href={`/projects/${id}/change-orders`}>Change orders</Link>
      </div>
      <div className="page-head">
        <div>
          <div className="small muted">{company?.name as string}</div>
          <h1>Change order #{co.number}: {co.title}</h1>
          <div className="small muted">
            {project.name as string}
            {project.address ? ` · ${project.address}` : ""}
            {client ? ` · ${client}` : " · In-house job"}
          </div>
        </div>
        <div className="row no-print">
          <span className={`badge ${CO_BADGE[co.status]}`}>{CO_STATUS_LABEL[co.status]}</span>
          <PrintButton />
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <section className="card stack">
        {co.description && <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{co.description}</p>}
        <table>
          <tbody>
            <tr><td>Client price change</td><td className="right"><strong>{money(co.price_change)}</strong></td></tr>
            <tr className="no-print"><td>Our cost change</td><td className="right">{money(co.cost_change)}</td></tr>
            <tr className="no-print"><td>Budget line</td><td className="right">{lineLabel ? ((lineLabel.category as string) || (lineLabel.name as string)) : co.new_category || `New line: ${co.title}`}</td></tr>
            {contract && (
              <tr className="no-print"><td>Sub contract change ({subName.get(contract.sub_id as string)}: {contract.title as string})</td><td className="right">{money(co.sub_change)}</td></tr>
            )}
            {co.days_change ? <tr><td>Schedule change</td><td className="right">{co.days_change} days</td></tr> : null}
          </tbody>
        </table>
        {co.status === "approved" && (
          <p className="success" style={{ margin: 0 }}>
            Approved by {co.approved_by_name} on {date(co.approved_at)}. The budget{hasClient ? ", contract price" : ""}
            {co.subcontract_id ? " and sub contract" : ""} were updated.
          </p>
        )}
        {co.status === "declined" && <p className="error" style={{ margin: 0 }}>Declined{co.decline_reason ? `: ${co.decline_reason}` : ""}.</p>}
        {waitingOnSub && contract && (
          <p className="notice" style={{ margin: 0 }}>
            Waiting for {subName.get(contract.sub_id as string) ?? "the sub"} to agree. Take it back or record their yes on <Link href={`/projects/${id}/contracts/${contract.id as string}#change-orders`}>their contract</Link>.
          </p>
        )}
        {co.status === "sent" && <p className="notice" style={{ margin: 0 }}>Sent {date(co.sent_at)}. The client sees it in their portal and can approve it there.</p>}
      </section>

      {open && (
        <div className="row no-print" style={{ marginBottom: "1rem" }}>
          {hasClient && co.status === "draft" && (
            <form action={sendChangeOrder}>{hidden}<button className="btn primary">Send to client</button></form>
          )}
          <form action={approveChangeOrderInHouse}>
            {hidden}
            <button className={`btn${hasClient ? "" : " primary"}`}>{hasClient ? "Client approved on paper: record it" : "Approve"}</button>
          </form>
          {co.status === "sent" && (
            <form action={setChangeOrderStatus}>{hidden}<input type="hidden" name="to" value="draft" /><button className="btn">Back to draft</button></form>
          )}
          <form action={setChangeOrderStatus}>{hidden}<input type="hidden" name="to" value="void" /><button className="btn danger">Void</button></form>
          {co.status === "draft" && (
            <form action={deleteChangeOrder}>{hidden}<button className="btn danger">Delete draft</button></form>
          )}
        </div>
      )}

      {open && (
        <details className="card no-print" open={co.status === "draft"}>
          <summary>Edit</summary>
          <form action={saveChangeOrder} className="stack" style={{ marginTop: "0.75rem" }}>
            {hidden}
            <ChangeOrderFields
              co={co}
              lines={(lines ?? []).map((l) => ({ id: l.id as string, label: ((l.category as string) || (l.name as string)) }))}
              contracts={(contracts ?? []).map((c) => ({ id: c.id as string, label: `${subName.get(c.sub_id as string) ?? "Sub"}: ${c.title} (${money(c.amount as number)})` }))}
              hasClient={hasClient}
            />
            <div><button className="btn primary">Save</button></div>
          </form>
        </details>
      )}
    </>
  );
}
