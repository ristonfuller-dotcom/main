import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { canSign, moneyBox, runningTotals, type PortalCO } from "@/lib/owner-portal";
import { clientApproveChangeOrder, clientDeclineChangeOrder } from "../../actions";

export const metadata = { title: "Change order" };

export default async function PortalChangeOrder({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; approved?: string }> }) {
  const { id } = await params;
  const { error, approved } = await searchParams;
  const supabase = await createClient();
  const [{ data: list }, { data: company }] = await Promise.all([
    supabase.rpc("client_change_orders"),
    supabase.from("company_settings").select("name").single(),
  ]);
  const co = ((list as PortalCO[] | null) ?? []).find((c) => c.id === id);
  if (!co) notFound();
  const { data: project } = await supabase.from("projects").select("name, address, contract_price").eq("id", co.project_id).maybeSingle();
  const jobCos = ((list as PortalCO[] | null) ?? []).filter((c) => c.project_id === co.project_id);
  const m = moneyBox((project?.contract_price as number | null) ?? null, jobCos, []);
  const run = runningTotals(m.original, jobCos).get(co.id);

  return (
    <>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <Link href="/portal/change-orders">← Change orders</Link>
        <span className="spacer" />
        <PrintButton />
      </div>
      {error && <p className="error">{error}</p>}
      {approved && <p className="success">Thank you. Your approval is recorded.</p>}
      <section className="card stack">
        <div className="small muted">{company?.name as string}</div>
        <h1 style={{ margin: 0 }}>Change order #{co.number}: {co.title}</h1>
        <div className="small muted">{project?.name as string}{project?.address ? ` · ${project.address}` : ""}</div>
        {co.description && <p style={{ whiteSpace: "pre-wrap" }}>{co.description}</p>}
        <table>
          <tbody>
            {run?.before != null && (canSign(co) || co.status === "approved") ? (
              <tr><td>Contract before this change</td><td className="right">{money(run.before)}</td></tr>
            ) : null}
            <tr><td>This change</td><td className="right"><strong>{co.price_change >= 0 ? "+ " : "- "}{money(Math.abs(co.price_change))}</strong></td></tr>
            {run?.after != null && (canSign(co) || co.status === "approved") ? (
              <tr><td><strong>Contract {co.status === "approved" ? "after" : "if you approve"}</strong></td><td className="right"><strong>{money(run.after)}</strong></td></tr>
            ) : null}
            {co.days_change ? <tr><td>Change to the schedule</td><td className="right">{co.days_change > 0 ? "+" : ""}{co.days_change} days</td></tr> : null}
          </tbody>
        </table>
        {canSign(co) ? (
          <p className="notice" style={{ margin: 0 }}>
            {co.work_starts && co.work_starts >= todayLocal() ? <>This work starts <strong>{date(co.work_starts)}</strong>. Please sign before then.</> : "Please sign before this work starts."} Once it has started, it can&apos;t be changed.
          </p>
        ) : null}
        {co.status === "sent" && co.work_started ? (
          <p className="notice" style={{ margin: 0 }}>This work has already started, so it&apos;s too late to sign this change. <Link href={`/portal/ask?job=${co.project_id}`}>Ask your builder</Link> what&apos;s still possible.</p>
        ) : null}
        {co.status === "approved" && <p className="success" style={{ margin: 0 }}>Approved by {co.approved_by_name} on {date(co.approved_at)}.</p>}
        {co.status === "declined" && <p className="notice" style={{ margin: 0 }}>You declined this change order.</p>}
        {co.status === "void" && <p className="notice" style={{ margin: 0 }}>This change order was cancelled.</p>}
      </section>

      {canSign(co) && (
        <div className="grid-2 no-print">
          <form action={clientApproveChangeOrder} className="card stack">
            <h2 style={{ margin: 0 }}>Approve</h2>
            <input type="hidden" name="id" value={co.id} />
            <label>Your full name<input name="signer_name" required autoComplete="name" /></label>
            <label className="check small">
              <input type="checkbox" name="agree" required /> I approve this change and the new contract price. Typing my name is my signature.
            </label>
            <div><button className="btn primary">Approve change order</button></div>
          </form>
          <form action={clientDeclineChangeOrder} className="card stack">
            <h2 style={{ margin: 0 }}>Decline</h2>
            <input type="hidden" name="id" value={co.id} />
            <label>Reason (optional)<textarea name="reason" /></label>
            <div><button className="btn danger">Decline</button></div>
          </form>
        </div>
      )}
    </>
  );
}
