import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date } from "@/lib/format";
import { PrintButton } from "@/components/PrintButton";
import { OwnerContractDoc } from "@/components/OwnerContractDoc";
import { KIND_LABEL, type OwnerContract, type OwnerContractKind } from "@/lib/owner-portal";
import { ProjectTabs } from "../../ProjectTabs";
import {
  deleteOwnerContract,
  recordOwnerPaperSignature,
  saveOwnerContract,
  sendOwnerContract,
  unsendOwnerContract,
} from "../../../owner-actions";

export const metadata = { title: "Owner contract" };

const SENT_MSG: Record<string, string> = {
  sent: "Sent. The owner got an email with a link to read and sign it.",
  not_sent: "It's in the owner's portal, but the email didn't go out (see Settings > Emails). Tell them to sign in.",
  failed: "It's in the owner's portal, but the email failed (see Settings > Emails). Tell them to sign in.",
  skipped: "It's in the owner's portal.",
};

export default async function OwnerContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string; sent?: string; signed?: string; edit?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, address, client_id, contract_price, start_date, target_date").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: row }, { data: company }, { data: owner }, { data: lines }] = await Promise.all([
    supabase.from("owner_contracts").select("*").eq("project_id", id).maybeSingle(),
    supabase.from("company_settings").select("name, phone, email, address, owner_contract_terms").maybeSingle(),
    project.client_id
      ? supabase.from("clients").select("name, email, phone, address").eq("id", project.client_id as string).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from("budget_lines").select("price").eq("project_id", id),
  ]);
  const c = row as OwnerContract | null;
  const editing = !c || (!c.signed_at && (!c.sent_at || sp.edit === "1"));
  const budgetPrice = (lines ?? []).reduce((s, l) => s + Number(l.price ?? 0), 0);
  const suggested = c?.amount ?? (project.contract_price as number | null) ?? (budgetPrice > 0 ? budgetPrice : null);

  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> /{" "}
        <Link href={`/projects/${id}/owner`}>Owner portal</Link>
      </div>
      <div className="row no-print">
        <h1 style={{ margin: 0 }}>Owner contract</h1>
        <span className="spacer" />
        {c ? <PrintButton /> : null}
      </div>
      <div className="no-print">
        <ProjectTabs id={id} active="owner" />
      </div>
      {sp.error && <p className="error">{sp.error}</p>}
      {sp.saved && <p className="success">Saved.</p>}
      {sp.sent && <p className="success">{SENT_MSG[sp.sent] ?? SENT_MSG.skipped}</p>}
      {sp.signed && <p className="success">Signature recorded. The job&apos;s contract price is set.</p>}
      {!project.client_id && (
        <p className="notice">This job has no owner yet. You can write the contract now; pick the owner in Overview &gt; Edit details before you send it.</p>
      )}

      {c && !c.signed_at && (
        <section className="card stack no-print">
          <div className="row">
            {c.sent_at ? (
              <span className="badge sent">Sent {date(c.sent_at)}. Waiting for the owner to sign.</span>
            ) : (
              <span className="badge draft">Draft. Only you can see it.</span>
            )}
            <span className="spacer" />
            {!c.sent_at ? (
              <form action={sendOwnerContract}>
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="id" value={c.id} />
                <button className="btn primary">Send to owner to sign</button>
              </form>
            ) : (
              <>
                <form action={sendOwnerContract}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="id" value={c.id} />
                  <button className="btn">Email it again</button>
                </form>
                <form action={unsendOwnerContract}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="id" value={c.id} />
                  <button className="btn">Take back to edit</button>
                </form>
              </>
            )}
          </div>
          <details>
            <summary className="small">The owner signed a paper copy?</summary>
            <form action={recordOwnerPaperSignature} className="row" style={{ marginTop: 8 }}>
              <input type="hidden" name="project_id" value={id} />
              <input type="hidden" name="id" value={c.id} />
              <input name="signed_name" placeholder="Name of the person who signed" aria-label="Name of the person who signed" required />
              <button className="btn">Record paper signature</button>
            </form>
          </details>
        </section>
      )}
      {c?.signed_at && (
        <p className="success no-print">
          Signed by {c.signed_name} on {date(c.signed_at)}
          {c.signed_how === "paper" ? " (paper copy)" : c.signed_ip ? ` in the owner portal (from ${c.signed_ip})` : " in the owner portal"}. It&apos;s locked; use{" "}
          <Link href={`/projects/${id}/change-orders`}>change orders</Link> for changes.
        </p>
      )}

      {editing ? (
        <form action={saveOwnerContract} className="card stack no-print">
          <input type="hidden" name="project_id" value={id} />
          {c ? <input type="hidden" name="id" value={c.id} /> : null}
          <div className="form-grid">
            <label>
              Contract type
              <select name="kind" defaultValue={c?.kind ?? "fixed_price"}>
                {(Object.keys(KIND_LABEL) as OwnerContractKind[]).map((k) => (
                  <option key={k} value={k}>{KIND_LABEL[k]}</option>
                ))}
              </select>
            </label>
            <label>
              Amount (price, estimate or maximum)
              <input name="amount" inputMode="decimal" defaultValue={suggested ?? ""} placeholder="e.g. 1250000" />
            </label>
            <label>
              Fee % (cost plus and GMP)
              <input name="fee_percent" inputMode="decimal" defaultValue={c?.fee_percent ?? ""} placeholder="e.g. 12" />
            </label>
            <label>
              Start
              <input name="start_date" type="date" defaultValue={c?.start_date ?? (project.start_date as string | null) ?? ""} />
            </label>
            <label>
              Finish
              <input name="finish_date" type="date" defaultValue={c?.finish_date ?? (project.target_date as string | null) ?? ""} />
            </label>
            <label className="wide">
              Payment terms
              <textarea
                name="payment_terms"
                rows={2}
                defaultValue={c?.payment_terms ?? "Monthly progress invoices for work done, due within 10 days."}
              />
            </label>
            <label className="wide">
              Scope of work
              <textarea name="scope_of_work" rows={6} defaultValue={c?.scope_of_work ?? ""} placeholder="What you'll build, e.g. per plans dated..., site work, foundation, framing..." />
            </label>
            <label className="wide">
              Not included (exclusions)
              <textarea name="exclusions" rows={3} defaultValue={c?.exclusions ?? ""} placeholder="e.g. Land, utility hookup fees, appliances, landscaping" />
            </label>
            <label className="wide">
              Special terms for this job
              <textarea name="special_terms" rows={3} defaultValue={c?.special_terms ?? ""} />
            </label>
            <label className="wide">
              Terms and conditions {c ? "" : "(the standard ones from Settings > Owner contract, change them here for this job only)"}
              <textarea name="terms" rows={10} defaultValue={c?.terms ?? ((company?.owner_contract_terms as string | undefined) ?? "")} />
            </label>
          </div>
          <div className="row">
            <button className="btn primary">{c ? "Save changes" : "Save contract"}</button>
            {c && c.sent_at ? <Link href={`/projects/${id}/owner/contract`} className="btn">Cancel</Link> : null}
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            This is a plain-language draft. Have your attorney review the standard terms once (Settings &gt; Owner contract).
          </p>
        </form>
      ) : !c.signed_at ? (
        <p className="no-print">
          <Link href={`/projects/${id}/owner/contract?edit=1`}>Edit the contract</Link>{" "}
          <span className="small muted">(the owner keeps seeing it while you edit; take it back first if you want it hidden)</span>
        </p>
      ) : null}

      {c ? (
        <>
          <h2 className="no-print">What the owner sees</h2>
          <OwnerContractDoc
            c={c}
            company={company as { name: string | null; phone: string | null; email: string | null; address: string | null } | null}
            owner={owner as { name: string; email: string | null; phone: string | null; address: string | null } | null}
            job={{ name: project.name as string, address: project.address as string | null }}
          />
          {!c.signed_at ? (
            <form action={deleteOwnerContract} className="no-print" style={{ marginTop: 12 }}>
              <input type="hidden" name="project_id" value={id} />
              <input type="hidden" name="id" value={c.id} />
              <button className="btn small danger">Delete this contract</button>
            </form>
          ) : null}
        </>
      ) : null}
    </>
  );
}
