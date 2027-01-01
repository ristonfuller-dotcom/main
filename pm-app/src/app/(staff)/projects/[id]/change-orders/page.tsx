import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { round2 } from "@/lib/estimate-math";
import { CO_BADGE, CO_STATUS_LABEL, coTaskOption, type ChangeOrder, type CoTask } from "@/lib/change-orders";
import { saveChangeOrder } from "../../co-actions";
import { ProjectTabs } from "../ProjectTabs";
import { ChangeOrderFields } from "./ChangeOrderFields";

export const metadata = { title: "Change orders" };

export default async function ChangeOrdersPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, client_id, contract_price").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: rows }, { data: lines }, { data: contracts }, { data: subs }, { data: tasks }] = await Promise.all([
    supabase.from("change_orders").select("*").eq("project_id", id).order("number"),
    supabase.from("budget_lines").select("id, name, category").eq("project_id", id).order("sort"),
    supabase.from("subcontracts").select("id, title, sub_id, amount").eq("project_id", id),
    supabase.from("subs").select("id, name"),
    supabase.from("schedule_tasks").select("id, name, start_date, status").eq("project_id", id).eq("status", "not_started").order("start_date").order("sort"),
  ]);
  const cos = (rows ?? []) as ChangeOrder[];
  const approved = cos.filter((c) => c.status === "approved");
  const pending = cos.filter((c) => c.status === "sent" || c.status === "draft");
  const sum = (list: ChangeOrder[], k: "price_change" | "cost_change") => round2(list.reduce((s, c) => s + Number(c[k]), 0));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link>
      </div>
      <h1>Change orders</h1>
      <ProjectTabs id={id} active="cos" />
      {error && <p className="error">{error}</p>}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Approved, price</div><div className="value">{money(sum(approved, "price_change"))}</div></div>
        <div className="stat"><div className="label">Approved, cost</div><div className="value">{money(sum(approved, "cost_change"))}</div></div>
        <div className="stat"><div className="label">Pending, price</div><div className="value">{money(sum(pending, "price_change"))}</div></div>
        {project.contract_price != null && (
          <div className="stat"><div className="label">Contract now</div><div className="value">{money(project.contract_price as number)}</div></div>
        )}
      </div>

      <section className="card table-wrap">
        {cos.length === 0 ? (
          <p className="muted">No change orders yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>#</th><th>Change</th><th className="right">Client price</th><th className="right">Our cost</th><th className="right">Days</th><th>Status</th><th>Date</th></tr>
            </thead>
            <tbody>
              {cos.map((c) => (
                <tr key={c.id}>
                  <td>{c.number}</td>
                  <td><Link href={`/projects/${id}/change-orders/${c.id}`}>{c.title}</Link></td>
                  <td className="right">{money(c.price_change)}</td>
                  <td className="right">{money(c.cost_change)}</td>
                  <td className="right">{c.days_change || "—"}</td>
                  <td><span className={`badge ${CO_BADGE[c.status]}`}>{c.status === "draft" && c.sub_asked_at ? "Waiting for sub" : CO_STATUS_LABEL[c.status]}</span></td>
                  <td className="nowrap small">{date(c.approved_at ?? c.sent_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <form action={saveChangeOrder} className="card stack">
        <h2 style={{ margin: 0 }}>New change order</h2>
        <input type="hidden" name="project_id" value={id} />
        <ChangeOrderFields
          lines={(lines ?? []).map((l) => ({ id: l.id as string, label: ((l.category as string) || (l.name as string)) }))}
          contracts={(contracts ?? []).map((c) => ({ id: c.id as string, label: `${subName.get(c.sub_id as string) ?? "Sub"}: ${c.title} (${money(c.amount as number)})` }))}
          tasks={((tasks ?? []) as CoTask[]).map(coTaskOption)}
          hasClient={!!project.client_id}
        />
        <div><button className="btn primary">Save draft</button></div>
      </form>
    </>
  );
}
