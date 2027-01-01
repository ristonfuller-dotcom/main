import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { BID_STATUS_LABEL, ledger, type SubInvoice, type Subcontract } from "@/lib/subs";
import { needsSignature } from "@/lib/subs";
import { payBlockers } from "@/lib/pay-check";
import { BillFields } from "@/components/BillFields";
import { SubInvoiceTable } from "@/components/SubInvoiceTable";
import { docsForInvoices } from "@/lib/files";
import { CertificateFile } from "@/components/CertificateFile";
import { vendorKey } from "@/lib/vendors";
import { loadScorecardData, scorecards } from "@/lib/scorecard";
import { ScorecardCard } from "@/components/Scorecard";
import { deleteSub, enterInvoice, makeSubLink, releaseRetainage, savePaperwork, saveSub, setAchStatus, setRetainage } from "../actions";
import { achLabel, paysByAch, type SubPaySetup } from "@/lib/ach";

export const metadata = { title: "Sub" };

export default async function SubPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string; link?: string }> }) {
  const { id } = await params;
  const { error, ok, link } = await searchParams;
  const online = process.env.PM_LOCAL === "1" && process.env.PM_ONLINE === "1";
  const supabase = await createClient();
  const { data: sub } = await supabase.from("subs").select("*").eq("id", id).maybeSingle();
  if (!sub) notFound();
  const [{ data: contracts }, { data: invoices }, { data: bids }, { data: projects }, { data: scopes }] = await Promise.all([
    supabase.from("subcontracts").select("*").eq("sub_id", id).order("created_at"),
    supabase.from("sub_invoices").select("*").eq("sub_id", id).order("invoice_date", { ascending: false }),
    supabase.from("sub_bids").select("id, scope_id, amount, status, submitted_at").eq("sub_id", id).order("submitted_at", { ascending: false }),
    supabase.from("projects").select("id, name"),
    supabase.from("scopes").select("id, title, project_id"),
  ]);
  const [{ data: settings }, { data: subDocs }, scData] = await Promise.all([
    supabase.from("company_settings").select("retainage_enabled").maybeSingle(),
    supabase.from("documents").select("id, file_name, sub_invoice_id, doc_kind, created_at").eq("sub_id", id).order("created_at", { ascending: false }),
    loadScorecardData(supabase),
  ]);
  const card = scorecards(scData, todayLocal(), todayLocal(30)).find((c) => c.sub.id === id);
  const { data: noFile } = await supabase.rpc("sub_certificates_missing", { p_sub_id: id });
  const retainageOn = !!settings?.retainage_enabled;
  const today = todayLocal();
  const ins = (sub.insurance_expires as string | null) ?? null;
  const wc = (sub.workers_comp_expires as string | null) ?? null;
  const flag = (d: string | null) => (!d ? "punch_list" : d < today ? "declined" : d <= todayLocal(30) ? "punch_list" : "signed");
  const coiFiles = ((subDocs ?? []) as { id: string; file_name: string; sub_invoice_id: string | null; doc_kind: string }[]).filter((d) => d.doc_kind === "insurance");
  const wcFiles = ((subDocs ?? []) as { id: string; file_name: string; doc_kind: string }[]).filter((d) => d.doc_kind === "workers_comp");
  const w9Files = ((subDocs ?? []) as { id: string; file_name: string; sub_invoice_id: string | null; doc_kind: string }[]).filter((d) => d.doc_kind === "w9");
  const cs = (contracts ?? []) as Subcontract[];
  const inv = (invoices ?? []) as SubInvoice[];
  const docs = await docsForInvoices(supabase, inv.map((i) => i.id));
  const blockers = await payBlockers(supabase, inv.filter((i) => i.status === "approved").map((i) => i.id));
  const jobName = new Map((projects ?? []).map((p) => [p.id as string, p.name as string]));
  const scope = new Map((scopes ?? []).map((s) => [s.id as string, s as { id: string; title: string; project_id: string }]));
  const contractTitle = new Map(cs.map((c) => [c.id, c.title]));
  const total = ledger(cs, inv);
  const back = `/subs/${id}`;
  const pay = sub as unknown as SubPaySetup & { pay_email: string | null; ach_updated_at: string | null };
  const payLabel = achLabel(pay);
  const payEmail = pay.pay_email ?? (sub.email as string | null) ?? "";
  const achButton = (status: string, label: string, primary = false) => (
    <form action={setAchStatus}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <button className={`btn small${primary ? " primary" : ""}`}>{label}</button>
    </form>
  );

  return (
    <>
      <div className="crumbs">
        <Link href="/subs">Subs</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{sub.name as string}</h1>
          <div className="muted small">{[sub.trade, sub.contact_name, sub.email, sub.phone].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="row">
          <Link className="btn" href={`/vendors/${encodeURIComponent(vendorKey(sub.name as string))}`}>Ledger</Link>
          <Link className="btn" href={`/subs/${id}/statement`}>Statement</Link>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      {link ? (
        <div className="notice stack">
          <strong>Sign-in link for {sub.name as string}</strong>
          <input readOnly value={link} aria-label="Sign-in link" />
          <span className="small">Copy it and text or email it to them. It works once and expires in 7 days.</span>
        </div>
      ) : online ? (
        <form action={makeSubLink} style={{ marginBottom: "0.75rem" }}>
          <input type="hidden" name="id" value={id} />
          <button className="btn small">Make a sign-in link to send them</button>
        </form>
      ) : null}

      <div className="stats" style={{ marginBottom: "1rem" }}>
        <div className="stat"><div className="label">Contracts</div><div className="value">{money(total.contract)}</div></div>
        <div className="stat"><div className="label">Billed</div><div className="value">{money(total.billed)}</div></div>
        <div className="stat"><div className="label">Paid</div><div className="value">{money(total.paid)}</div></div>
        <div className="stat"><div className="label">Not paid yet</div><div className="value">{money(total.unpaid)}</div></div>
        <div className="stat"><div className="label">Left to bill</div><div className="value">{money(total.remaining)}</div></div>
        {total.retainageHeld > 0 && <div className="stat"><div className="label">Retainage held</div><div className="value">{money(total.retainageHeld)}</div></div>}
      </div>

      {card && <ScorecardCard s={card} jobName={jobName} />}

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Paperwork</h2>
        <div className="row">
          <span className={`badge ${flag(ins)}`}>Insurance {ins ? `${ins < today ? "expired" : "good until"} ${date(ins)}` : "not on file"}</span>
          {sub.workers_comp_exempt ? <span className="badge signed">Workers comp: no employees</span> : <span className={`badge ${flag(wc)}`}>Workers comp {wc ? `${wc < today ? "expired" : "good until"} ${date(wc)}` : "not on file"}</span>}
          <span className={`badge ${sub.w9_received ? "signed" : "punch_list"}`}>{sub.w9_received ? "W-9 on file" : "No W-9"}</span>
        </div>
        {((noFile as string[] | null) ?? []).length > 0 && (
          <div className="small late">We have a date but no certificate file for it. They can&apos;t send invoices until it&apos;s in. They can add it in their portal, or you can under Update paperwork.</div>
        )}
        {(coiFiles.length > 0 || wcFiles.length > 0 || w9Files.length > 0) && (
          <div className="small">
            {coiFiles.map((d) => <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 Insurance: {d.file_name}</a>)}
            {wcFiles.map((d) => <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 Workers comp: {d.file_name}</a>)}
            {w9Files.map((d) => <a key={d.id} href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer" style={{ marginRight: 8 }}>📄 W-9: {d.file_name}</a>)}
          </div>
        )}
        <details>
          <summary className="small">Update paperwork</summary>
          <form action={savePaperwork} className="stack" style={{ marginTop: 6 }}>
            <input type="hidden" name="id" value={id} />
            <p className="small muted" style={{ margin: 0 }}>
              One certificate can cover both. Every certificate has a Workers Compensation section printed on it, so only enter a workers comp date if
              that section has a policy number and dates. If it&apos;s blank, tick &quot;No employees&quot; or ask for their separate certificate.
            </p>
            <div className="form-grid">
              <CertificateFile name="insurance_file" kind="insurance" label="Insurance certificate (PDF fills in the dates)" />
              <label>Liability insurance good until<input type="date" name="insurance_expires" defaultValue={ins ?? ""} /></label>
              <CertificateFile name="workers_comp_file" kind="workers_comp" label="Separate workers comp certificate, if there is one" />
              <label>Workers comp good until<input type="date" name="workers_comp_expires" defaultValue={wc ?? ""} /></label>
              <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}><input type="checkbox" name="workers_comp_exempt" defaultChecked={!!sub.workers_comp_exempt} /> No employees (doesn&apos;t need workers comp)</label>
              <label>Exact legal name, for contracts<input name="legal_name" defaultValue={(sub.legal_name as string) ?? ""} placeholder={sub.name as string} /></label>
              <label>Alaska contractor registration #<input name="license_no" defaultValue={(sub.license_no as string) ?? ""} /></label>
              <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}><input type="checkbox" name="license_not_needed" defaultChecked={!!sub.license_not_needed} /> Registration not required for their work</label>
              <label>W-9 (PDF)<input type="file" name="w9_file" accept="application/pdf,image/jpeg,image/png" /></label>
              <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}><input type="checkbox" name="w9_received" defaultChecked={!!sub.w9_received} /> W-9 received</label>
            </div>
            <div><button className="btn primary">Save paperwork</button></div>
          </form>
        </details>
      </section>

      <section className="card stack" id="pay">
        <h2 style={{ margin: 0 }}>How they get paid</h2>
        <div className="row">
          <span className={`badge ${payLabel.badge}`}>{payLabel.text}</span>
          {pay.pay_method === "ach" && payEmail ? <span className="small muted">QuickBooks bank form goes to {payEmail}</span> : null}
          {pay.ach_updated_at ? <span className="small muted">Updated {date(pay.ach_updated_at.slice(0, 10))}</span> : null}
        </div>
        {pay.pay_method === "ach" && pay.ach_status === "asked" && (
          <div className="notice small stack">
            <strong>Your move: send QuickBooks&apos; bank form</strong>
            <ol style={{ margin: 0, paddingLeft: "1.2rem" }}>
              <li>In QuickBooks, go to Expenses → Vendors and open {sub.name as string}.</li>
              <li>Choose <strong>Ask for payment info</strong> and send it to <strong>{payEmail}</strong>.</li>
              <li>They type their bank details into Intuit&apos;s secure form. Job Manager never sees or stores bank numbers.</li>
            </ol>
            <div className="row">{achButton("invited", "I sent the QuickBooks request", true)}{achButton("ready", "Their bank is already in QuickBooks")}</div>
          </div>
        )}
        {pay.pay_method === "ach" && pay.ach_status === "invited" && (
          <div className="stack small">
            <span>Waiting on {sub.name as string} to fill in QuickBooks&apos; bank form. They can tap &quot;I added my bank&quot; in their portal, or you can mark it when QuickBooks shows their bank.</span>
            <div className="row">{achButton("ready", "Bank is on file in QuickBooks", true)}{achButton("asked", "Send the request again")}</div>
          </div>
        )}
        {paysByAch(pay) && (
          <p className="small muted" style={{ margin: 0 }}>
            Pay their approved bills in QuickBooks → Bills → Pay by <strong>bank transfer (ACH)</strong>. Standard ACH is free and lands in 3 to 5 business days.
            With QuickBooks connected, the payment comes back here as paid (ACH) and the sub gets an email with the date it should land.
          </p>
        )}
        <details>
          <summary className="small">Change how they get paid</summary>
          <div className="stack" style={{ marginTop: 6 }}>
            <form action={setAchStatus} className="row">
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="status" value={pay.pay_method === "ach" && pay.ach_status !== "none" ? pay.ach_status : "asked"} />
              <label className="small">Email for QuickBooks&apos; bank form<input name="pay_email" type="email" defaultValue={payEmail} /></label>
              <button className="btn small">{pay.pay_method === "ach" ? "Save email" : "Switch to direct deposit"}</button>
            </form>
            {pay.pay_method === "ach" && achButton("none", "Switch back to checks")}
            <span className="small muted">Subs can pick this themselves in their portal. Switching to direct deposit here doesn&apos;t email them; send QuickBooks&apos; form next.</span>
          </div>
        </details>
      </section>

      <h2>Contracts</h2>
      <section className="card table-wrap">
        {cs.length === 0 ? (
          <p className="muted">No contracts yet. Award them a bid on a job&apos;s Subs and scopes tab.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Job</th>
                <th>Work</th>
                <th className="right">Contract</th>
                <th className="right">Billed</th>
                <th className="right">Paid</th>
                <th className="right">Left</th>
                {retainageOn && <th className="right">Retainage</th>}
              </tr>
            </thead>
            <tbody>
              {cs.map((c) => {
                const l = ledger([c], inv.filter((i) => i.subcontract_id === c.id));
                return (
                  <tr key={c.id}>
                    <td><Link href={`/projects/${c.project_id}/scopes`}>{jobName.get(c.project_id)}</Link></td>
                    <td>
                      <Link href={`/projects/${c.project_id}/contracts/${c.id}`}>{c.title}</Link>
                      <div>
                        {c.signed_at ? (
                          <span className="small muted">Signed {date(c.signed_at)}</span>
                        ) : needsSignature(c) ? (
                          <span className="badge punch_list">Not signed yet</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="right">{money(l.contract)}</td>
                    <td className="right">{money(l.billed)}</td>
                    <td className="right">{money(l.paid)}</td>
                    <td className="right">{money(l.remaining)}</td>
                    {retainageOn && (
                      <td className="right">
                        <form action={setRetainage} className="row" style={{ justifyContent: "flex-end" }}>
                          <input type="hidden" name="subcontract_id" value={c.id} /><input type="hidden" name="back" value={back} />
                          <input name="retainage_pct" type="number" step="0.5" min="0" max="50" defaultValue={Number(c.retainage_pct ?? 0)} style={{ width: 70 }} aria-label="Retainage %" />%
                          <button className="btn small">Set</button>
                        </form>
                        {l.retainageHeld > 0 && (
                          <form action={releaseRetainage} className="row" style={{ justifyContent: "flex-end", marginTop: 4 }}>
                            <input type="hidden" name="subcontract_id" value={c.id} /><input type="hidden" name="back" value={back} />
                            <span className="small">{money(l.retainageHeld)} held</span>
                            <button className="btn small">Release</button>
                          </form>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <h2>Invoices</h2>
      <section className="card stack">
        <SubInvoiceTable invoices={inv.map((i) => ({ ...i, jobName: jobName.get(i.project_id), contractTitle: contractTitle.get(i.subcontract_id) }))} back={back} docs={docs} showJob bulk blockers={blockers} />
        {cs.length > 0 && (
          <details>
            <summary>Add an invoice they emailed or mailed you</summary>
            <form action={enterInvoice} className="stack" style={{ marginTop: "0.75rem" }}>
              <input type="hidden" name="back" value={back} />
              <BillFields staff contracts={cs.map((c) => ({ id: c.id, label: `${jobName.get(c.project_id)}: ${c.title}`, left: ledger([c], inv.filter((i) => i.subcontract_id === c.id)).remaining }))} />
              <div className="form-grid">
                <label>Invoice date<input name="invoice_date" type="date" /></label>
                <label>Due date<input name="due_date" type="date" /></label>
                <label>Work from<input name="period_from" type="date" /></label>
                <label>Work to<input name="period_to" type="date" /></label>
                <label className="wide">What it covers<input name="description" placeholder="e.g. Rough-in complete" /></label>
                <label className="wide">Invoice PDF or photo<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
                <label className="wide">Lien waiver (optional)<input name="waiver" type="file" accept="application/pdf,image/jpeg,image/png" /></label>
              </div>
              <div><button className="btn primary">Add invoice</button></div>
            </form>
          </details>
        )}
      </section>

      {(bids ?? []).length > 0 && (
        <>
          <h2>Bids</h2>
          <section className="card table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Job</th><th>Scope</th><th className="right">Price</th><th>Status</th></tr></thead>
              <tbody>
                {(bids ?? []).map((b) => {
                  const s = scope.get(b.scope_id as string);
                  return (
                    <tr key={b.id as string}>
                      <td className="nowrap">{date(b.submitted_at as string)}</td>
                      <td>{s ? jobName.get(s.project_id) : "—"}</td>
                      <td>{s ? <Link href={`/projects/${s.project_id}/scopes/${s.id}`}>{s.title}</Link> : "—"}</td>
                      <td className="right">{money(b.amount as number)}</td>
                      <td>{BID_STATUS_LABEL[b.status as string]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </>
      )}

      <details className="card">
        <summary>Edit sub</summary>
        <form action={saveSub} className="stack" style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={id} />
          <div className="form-grid">
            <label>Company name<input name="name" required defaultValue={sub.name as string} /></label>
            <label>Trade<input name="trade" defaultValue={(sub.trade as string) ?? ""} /></label>
            <label>Contact person<input name="contact_name" defaultValue={(sub.contact_name as string) ?? ""} /></label>
            <label>Email<input name="email" type="email" defaultValue={(sub.email as string) ?? ""} /></label>
            <label>Phone<input name="phone" defaultValue={(sub.phone as string) ?? ""} /></label>
            <label className="wide">Mailing address<textarea name="address" rows={2} defaultValue={(sub.address as string) ?? ""} /></label>
            <label className="wide">Notes<textarea name="notes" defaultValue={(sub.notes as string) ?? ""} /></label>
          </div>
          <div><button className="btn primary">Save</button></div>
        </form>
      </details>
      <details className="card">
        <summary>Delete sub</summary>
        <form action={deleteSub} style={{ marginTop: "0.75rem" }}>
          <input type="hidden" name="id" value={id} />
          <button className="btn danger">Delete {sub.name as string}</button>
        </form>
      </details>
    </>
  );
}
