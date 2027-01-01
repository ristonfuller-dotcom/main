import { readQboNote } from "@/lib/qbo-note";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { money, todayLocal } from "@/lib/format";
import { ledger, type ExtraRequest, type SubInvoice, type Subcontract } from "@/lib/subs";
import { BillFields } from "@/components/BillFields";
import { ExtraToAnswer, type ExtraFile } from "@/components/ExtraRequests";
import { SubInvoiceTable } from "@/components/SubInvoiceTable";
import { docsForInvoices } from "@/lib/files";
import { payBlockers } from "@/lib/pay-check";
import { supplierWaivers, waiverJobMissing } from "@/lib/waivers";
import { getProfile } from "@/lib/auth";
import { gatherBills } from "@/lib/qbo-sync";
import { paysByAch, type SubPaySetup } from "@/lib/ach";
import { enterInvoice, saveWaiverDetails } from "../subs/actions";
import { CompareWithQuickBooks } from "@/components/CompareWithQuickBooks";
import { QuickBooksMismatches } from "@/components/QuickBooksMismatches";
import { checkMismatchesNow, hideMismatch, markExportedAsSent, sendToQuickBooks } from "../settings/qbo-actions";

const CLIENT_JOB_NOTE = "This is a client's job. The client isn't charged for this unless you also send them a change order.";

export const metadata = { title: "Bills" };

/** Every sub invoice in one place: 1. approve, 2. pay, 3. done. */
export default async function BillsPage({
  searchParams,
}: {
  searchParams: Promise<{ job?: string; error?: string; ok?: string; approved?: string; qbo_sent?: string; qbo_marked?: string; show?: string }>;
}) {
  const { job, error, ok, approved, qbo_sent, qbo_marked, show } = await searchParams;
  const supabase = await createClient();
  const me = await getProfile();
  const isOwner = me?.role === "owner";
  let invQuery = supabase.from("sub_invoices").select("*").order("invoice_date", { ascending: false });
  if (job) invQuery = invQuery.eq("project_id", job);
  const [{ data: invoices }, { data: subs }, { data: contracts }, { data: projects }, toQbo, { data: qboStatus }, { data: openAsks }, { data: changes }] = await Promise.all([
    invQuery,
    supabase.from("subs").select("id, name, pay_method, ach_status"),
    supabase.from("subcontracts").select("id, sub_id, project_id, title, amount"),
    supabase.from("projects").select("id, name, client_id, property_owner, address, legal_description"),
    // The QuickBooks summary must not take the whole Bills page down if its read fails.
    gatherBills(supabase, true).catch(() => null),
    supabase.rpc("qbo_status"),
    supabase.from("sub_extra_requests").select("*").eq("status", "open").order("created_at"),
    supabase.from("change_orders").select("subcontract_id, sub_change").eq("status", "approved"),
  ]);
  const qboConnected = !!(qboStatus as { connected?: boolean } | null)?.connected;
  const { count: hidden } = isOwner && qboConnected
    ? await supabase.from("qbo_mismatches").select("key", { count: "exact", head: true }).eq("hidden", true)
    : { count: 0 };
  const inv = (invoices ?? []) as SubInvoice[];
  const cs = (contracts ?? []) as Subcontract[];
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const achSubs = new Set((subs ?? []).filter((s) => paysByAch(s as unknown as SubPaySetup)).map((s) => s.id as string));
  const achAsked = (subs ?? []).filter((s) => s.pay_method === "ach" && s.ach_status === "asked");
  const jobName = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  // On a client's job, extra work comes out of our pocket unless the client gets a change order.
  const clientJobs = new Set((projects ?? []).filter((p) => p.client_id).map((p) => p.id as string));
  const contractTitle = new Map(cs.map((c) => [c.id, c.title]));
  const madeOutTo = new Map((projects ?? []).map((p) => [p.id as string, { owner: p.property_owner as string | null, address: p.address as string | null }]));
  const rows = inv.map((i) => ({ ...i, madeOutTo: madeOutTo.get(i.project_id), subName: subName.get(i.sub_id), jobName: jobName.get(i.project_id), contractTitle: contractTitle.get(i.subcontract_id) }));
  const byOldest = (a: SubInvoice, b: SubInvoice) => a.invoice_date.localeCompare(b.invoice_date);
  const toApprove = rows.filter((i) => i.status === "submitted").sort(byOldest);
  const toPay = rows.filter((i) => i.status === "approved").sort(byOldest);
  const monthStart = todayLocal().slice(0, 8) + "01";
  const paidAll = rows.filter((i) => i.status === "paid");
  const paid = show === "all" ? paidAll : paidAll.slice(0, 15);
  const paidThisMonth = paidAll.filter((i) => (i.paid_date ?? "") >= monthStart);
  const rejected = rows.filter((i) => i.status === "rejected").slice(0, 10);
  // Jobs with a waiver to sign that can't be filled in yet.
  const needWaiver = new Set(rows.filter((i) => i.status !== "rejected" && i.waiver_status !== "unconditional").map((i) => i.project_id));
  const incomplete = (projects ?? []).filter((p) => needWaiver.has(p.id as string)).map((p) => ({ p, missing: waiverJobMissing(p) })).filter((x) => x.missing.length);
  const [docs, blockers, suppliers] = await Promise.all([
    docsForInvoices(supabase, [...toApprove, ...toPay, ...paid].map((i) => i.id)),
    payBlockers(supabase, toPay.map((i) => i.id)),
    supplierWaivers(supabase, rows.map((i) => i.id)),
  ]);
  const notReady = toPay.filter((i) => (blockers.get(i.id)?.length ?? 0) > 0).length;
  const sum = (l: SubInvoice[]) => l.reduce((t, i) => t + Number(i.amount) - Number(i.retainage_held ?? 0), 0);
  const back = job ? `/bills?job=${job}` : "/bills";
  const qbo_error = (await readQboNote()).error;
  const sentCounts = qbo_sent?.split(",");
  // Contracts with money left first. A used-up one can still be billed for extra work.
  const billable = cs
    .filter((c) => !job || c.project_id === job)
    .map((c) => ({ id: c.id, label: `${subName.get(c.sub_id)} · ${jobName.get(c.project_id)}: ${c.title}`, left: ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining }))
    .sort((a, b) => Number(b.left > 0) - Number(a.left > 0) || a.label.localeCompare(b.label));
  const contractOf = new Map(cs.map((c) => [c.id, c]));
  const asks = ((openAsks ?? []) as ExtraRequest[]).filter((r) => !job || r.project_id === job);
  const { data: askFiles } = asks.length
    ? await supabase.from("documents").select("id, file_name, extra_request_id").in("extra_request_id", asks.map((r) => r.id))
    : { data: [] };
  // Next to a bill with extra work: what's already been added or asked, so the same work isn't approved twice.
  const extraSoFar = new Map<string, string>();
  for (const cid of new Set(toApprove.filter((i) => Number(i.extra_amount ?? 0) > 0).map((i) => i.subcontract_id))) {
    const added = (changes ?? []).filter((x) => x.subcontract_id === cid && Number(x.sub_change) > 0);
    const asked = asks.filter((r) => r.subcontract_id === cid);
    const parts = [
      added.length ? `${money(added.reduce((t, x) => t + Number(x.sub_change), 0))} already added in ${added.length} change order${added.length === 1 ? "" : "s"}` : "",
      asked.length ? `${money(asked.reduce((t, r) => t + Number(r.amount), 0))} more asked for above` : "",
    ].filter(Boolean);
    const notes = [
      parts.length ? `On this contract: ${parts.join(", ")}. Check it isn't the same work.` : "",
      clientJobs.has(contractOf.get(cid)?.project_id ?? "") ? CLIENT_JOB_NOTE : "",
    ].filter(Boolean);
    if (notes.length) extraSoFar.set(cid, notes.join(" "));
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bills{job ? <span className="muted"> · {jobName.get(job)}</span> : null}</h1>
          <div className="small muted">Every sub invoice lands here. Approve it, pay it, done.</div>
        </div>
        {job ? <Link className="btn" href="/bills">All jobs</Link> : null}
      </div>
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      {approved && <p className="success">Approved {approved} invoice{approved === "1" ? "" : "s"}. They&apos;re in each job&apos;s costs now. Pay them, then mark them paid below.</p>}
      {sentCounts && <p className="success">Sent {sentCounts[0]} bill(s) to QuickBooks.{sentCounts[2] && sentCounts[2] !== "0" ? ` ${sentCounts[2]} paid in QuickBooks, now marked paid here.` : ""}</p>}
      {qbo_marked && <p className="success">Marked {qbo_marked} item(s) as entered in QuickBooks.</p>}
      {qbo_error && <p className="error">{qbo_error}</p>}

      {isOwner && qboConnected && <CompareWithQuickBooks />}
      {isOwner && qboConnected && <QuickBooksMismatches />}

      <div className="steps">
        <a className={`step${toApprove.length ? " hot" : ""}`} href="#approve">
          <div className="n">1. To approve</div>
          <div className="v">{toApprove.length}</div>
          <div className="small muted">{money(sum(toApprove))}</div>
        </a>
        <a className={`step${toPay.length ? " hot" : ""}`} href="#pay">
          <div className="n">2. To pay</div>
          <div className="v">{toPay.length}</div>
          <div className="small muted">{money(sum(toPay))}{notReady ? ` · ${notReady} not ready` : ""}</div>
        </a>
        <a className="step" href="#paid">
          <div className="n">3. Paid this month</div>
          <div className="v">{paidThisMonth.length}</div>
          <div className="small muted">{money(sum(paidThisMonth))}</div>
        </a>
      </div>

      {incomplete.map(({ p, missing }) => (
        <form key={p.id as string} action={saveWaiverDetails} className="card stack waiver-details" id="waiver-details">
          <input type="hidden" name="project_id" value={p.id as string} />
          <input type="hidden" name="back" value={back} />
          <div><strong>Lien waivers for {p.name as string} need the {missing.join(" and the ")}.</strong> The sub can&apos;t sign until it&apos;s in. You enter it once per job.</div>
          <div className="form-grid">
            {missing.includes("property owner") && <label className="wide">Property owner, exactly as on the deed<input name="property_owner" required placeholder="e.g. Example Holdings LLC" /></label>}
            {missing.length > 1 || !missing.includes("property owner") ? (
              <>
                <label>Job address<input name="address" /></label>
                <label>Or the legal description<input name="legal_description" placeholder="e.g. Lot 4, Block 2, Example Subdivision" /></label>
              </>
            ) : null}
          </div>
          <div><button className="btn primary">Save</button></div>
        </form>
      ))}

      <h2 id="approve">1. To approve</h2>
      <p className="small muted" style={{ marginTop: 0 }}>Open the PDF and check it. Approve what&apos;s right, or Reject with a reason the sub will see.</p>
      <ExtraToAnswer
        requests={asks}
        files={(askFiles ?? []) as ExtraFile[]}
        back={back}
        who={(r) => ({ sub: subName.get(r.sub_id) ?? "A sub", work: `${jobName.get(r.project_id) ?? ""}: ${contractTitle.get(r.subcontract_id) ?? ""}`, contract: Number(contractOf.get(r.subcontract_id)?.amount ?? 0), note: clientJobs.has(r.project_id) ? CLIENT_JOB_NOTE : undefined })}
      />
      <section className="card">
        {toApprove.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nothing to approve. When a sub sends an invoice, it shows up here and on Today.</p>
        ) : (
          <SubInvoiceTable invoices={toApprove} back={back} docs={docs} showSub showJob={!job} bulk formKey="approve" suppliers={suppliers} extraSoFar={extraSoFar} />
        )}
      </section>

      <h2 id="pay">2. Approved: pay these</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        Pay the sub the way you always do (check, or ACH in QuickBooks Bill Pay for subs marked <span className="badge signed">ACH</span>), then press Mark paid so the
        job and the sub&apos;s statement show it. With QuickBooks connected, bills paid there get marked paid here by themselves.
      </p>
      {achAsked.length > 0 && (
        <p className="notice small">
          <strong>Want direct deposit:</strong>{" "}
          {achAsked.map((s, n) => (
            <span key={s.id as string}>
              {n > 0 ? ", " : ""}
              <Link href={`/subs/${s.id}#pay`}>{s.name as string}</Link>
            </span>
          ))}
          . Send each one QuickBooks&apos; bank form (Vendors → the sub → Ask for payment info).
        </p>
      )}
      {isOwner && toQbo && (toQbo.length > 0 || qboConnected) && (
        <details className="card">
          <summary>Pay through QuickBooks ({toQbo.length} waiting to go over)</summary>
          <div className="stack" style={{ marginTop: "0.75rem" }}>
            <div className="row">
              {qboConnected ? (
                <form action={sendToQuickBooks}>
                  <input type="hidden" name="back" value="/bills" />
                  <button className="btn primary">Send to QuickBooks and check payments</button>
                </form>
              ) : (
                <>
                  <a className="btn primary" href="/exports/qbo-bills">Download bills for QuickBooks (CSV)</a>
                  {toQbo.length > 0 && (
                    <form action={markExportedAsSent}>
                      <input type="hidden" name="back" value="/bills" />
                      <button className="btn small">I imported these, don&apos;t list them again</button>
                    </form>
                  )}
                </>
              )}
            </div>
            {qboConnected && (
              <div className="row">
                <form action={checkMismatchesNow}><button className="btn small">Check that bills match (sends nothing)</button></form>
                {!!hidden && <form action={hideMismatch}><button className="btn small">Show {hidden} difference{hidden === 1 ? "" : "s"} you said {hidden === 1 ? "is" : "are"} fine</button></form>}
              </div>
            )}
            {!qboConnected && (
              <p className="small muted" style={{ margin: 0 }}>
                In QuickBooks: Settings → Import data → Bills, then pick this file. Once QuickBooks is connected, payments made there get marked paid here by themselves.
              </p>
            )}
          </div>
        </details>
      )}
      <section className="card">
        {toPay.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nothing waiting to be paid.</p>
        ) : (
          <>
            {notReady > 0 && (
              <p className="notice small" style={{ marginTop: 0 }}>
                <strong>{notReady} of {toPay.length} not ready to pay.</strong> Each bill shows what&apos;s missing: a signed contract, current paperwork, the
                waiver for this invoice, the unconditional waiver for the sub&apos;s last payment, or a waiver from one of their suppliers. The app fills in each waiver from the sub&apos;s invoice and the sub signs it in their portal. Got one on
                paper? Add it under Lien waiver.
              </p>
            )}
            <SubInvoiceTable invoices={toPay} back={back} docs={docs} showSub showJob={!job} bulk formKey="pay" suppliers={suppliers} blockers={blockers} achSubs={achSubs} />
          </>
        )}
      </section>

      <h2 id="paid">3. Paid</h2>
      <section className="card">
        {paid.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Nothing paid yet.</p>
        ) : (
          <>
            <SubInvoiceTable invoices={paid} back={back} docs={docs} showSub showJob={!job} suppliers={suppliers} achSubs={achSubs} />
            {paidAll.length > paid.length && (
              <p className="small" style={{ marginBottom: 0 }}>
                <Link href={`${back}${back.includes("?") ? "&" : "?"}show=all#paid`}>Show all {paidAll.length} paid</Link>
              </p>
            )}
          </>
        )}
      </section>

      {rejected.length > 0 && (
        <details className="card">
          <summary>Sent back to the sub ({rejected.length})</summary>
          <div style={{ marginTop: "0.75rem" }}>
            <SubInvoiceTable invoices={rejected} back={back} showSub showJob={!job} />
          </div>
        </details>
      )}

      <details className="card">
        <summary>Add an invoice a sub emailed or handed you</summary>
        {billable.length === 0 ? (
          <p className="muted small">No sub contracts yet. Award a bid on a job&apos;s Bids tab first.</p>
        ) : (
          <form action={enterInvoice} className="stack" style={{ marginTop: "0.75rem" }}>
            <input type="hidden" name="back" value={back} />
            <BillFields contracts={billable} staff />
            <div className="form-grid">
              <label>Invoice date<input name="invoice_date" type="date" /></label>
              <label>Due date<input name="due_date" type="date" /></label>
              <label>Work from<input name="period_from" type="date" /></label>
              <label>Work to<input name="period_to" type="date" /></label>
              <label className="wide">What it covers<input name="description" placeholder="e.g. Rough-in complete" /></label>
              <label className="wide">PDF or photo<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
            </div>
            <label className="check"><input type="checkbox" name="is_final" /> This is the sub&apos;s last invoice on this contract</label>
            <div><button className="btn primary">Add invoice</button></div>
          </form>
        )}
      </details>
    </>
  );
}
