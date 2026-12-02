import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ESTIMATE_STATUS_LABEL, date, money } from "@/lib/format";
import type { CatalogItem, CostCode, CostType, Estimate, EstimateLine, Project } from "@/lib/types";
import { linePrice } from "@/lib/estimate-math";
import { approveInHouse, backToDraft, copyEstimate, declineForClient, deleteEstimate, sendEstimate, signInPerson } from "../actions";
import { EstimateEditor } from "./EstimateEditor";
import { CopyLink } from "./CopyLink";

export default async function EstimatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; sent?: string; signed?: string }>;
}) {
  const { id } = await params;
  const { error, sent, signed } = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase.from("estimates").select("*").eq("id", id).maybeSingle();
  if (!data) notFound();
  const est = data as Estimate;

  const [{ data: project }, { data: lines }, { data: catalog }, { data: codes }, { data: types }, { data: settings }, { data: sig }] =
    await Promise.all([
      supabase.from("projects").select("*, clients(name, email)").eq("id", est.project_id).single(),
      supabase.from("estimate_lines").select("*").eq("estimate_id", id).order("sort"),
      supabase.from("catalog_items").select("*").eq("active", true).order("name"),
      supabase.from("cost_codes").select("*").order("sort").order("code"),
      supabase.from("cost_types").select("*").order("sort").order("name"),
      supabase.from("company_settings").select("default_markup_pct").single(),
      supabase.from("estimate_signatures").select("*").eq("estimate_id", id).maybeSingle(),
    ]);
  const p = project as Project & { clients: { name: string; email: string | null } | null };
  const estLines = (lines ?? []) as EstimateLine[];
  const optionalLines = estLines.filter((l) => l.is_optional);
  const editable = est.status === "draft";
  const canSign = est.status === "sent" || est.status === "viewed";

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${p.id}`}>{p.name}</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>
            {est.title} <span className="muted">v{est.version}</span>
          </h1>
          <div className="row small muted">
            <span className={`badge ${est.status}`}>{ESTIMATE_STATUS_LABEL[est.status]}</span>
            <span>For {p.clients?.name ?? "no client yet"}</span>
            {est.sent_at ? <span>Sent {date(est.sent_at)}</span> : null}
            {est.viewed_at ? <span>Viewed {date(est.viewed_at)}</span> : null}
            {est.signed_at ? <span>Signed {date(est.signed_at)}</span> : null}
          </div>
        </div>
        <div className="row no-print">
          <Link className="btn" href={`/estimates/${est.id}/proposal`}>
            Proposal preview
          </Link>
          {(editable || canSign) && !p.signed_estimate_id ? (
            <form action={approveInHouse}>
              <input type="hidden" name="id" value={est.id} />
              <button
                className={p.client_id ? "btn" : "btn primary"}
                title="Lock this estimate and make it the job budget, without a client signature"
              >
                Approve as budget
              </button>
            </form>
          ) : null}
          {editable && p.client_id ? (
            <form action={sendEstimate}>
              <input type="hidden" name="id" value={est.id} />
              <button className="btn primary" title="Save your changes first">
                Send to client
              </button>
            </form>
          ) : null}
          {canSign || est.status === "declined" ? (
            <form action={backToDraft}>
              <input type="hidden" name="id" value={est.id} />
              <button className="btn">Back to draft</button>
            </form>
          ) : null}
          <form action={copyEstimate}>
            <input type="hidden" name="id" value={est.id} />
            <button className="btn" disabled={!!p.signed_estimate_id}>
              Copy as new version
            </button>
          </form>
        </div>
      </div>

      {error ? <p className="error">{error}</p> : null}
      {sent ? (
        <p className="success">
          Marked as sent. Send the client this link. They sign in with {p.clients?.email ?? "their email"} to view and
          sign it.
        </p>
      ) : null}
      {signed ? (
        <p className="success">
          {p.client_id ? "Signed. The contract price and budget are set on the project." : "Approved. The budget is set on the project."}{" "}
          <Link href={`/projects/${p.id}/budget`}>See the budget</Link>
        </p>
      ) : null}
      {est.status === "declined" ? (
        <p className="error">
          Declined {date(est.declined_at)}
          {est.decline_reason ? `: “${est.decline_reason}”` : "."}
        </p>
      ) : null}
      {est.status === "signed" ? (
        <p className="notice">
          This estimate is signed and locked. It set the contract price ({money(sig?.total)}) and the job budget.
          {sig ? ` Signed by ${sig.signer_name}${sig.signed_in_person ? " in person" : " online"}, ${date(sig.signed_at)}${sig.ip ? `, from ${sig.ip}` : ""}.` : ""}
        </p>
      ) : null}
      {!editable && est.status !== "signed" ? (
        <p className="notice small">
          Sent estimates can&apos;t be edited, so the client signs exactly what they saw. Use Back to draft to change it
          (the client loses access until you send it again).
        </p>
      ) : null}

      {canSign ? (
        <section className="card no-print">
          <h2>Client link</h2>
          <CopyLink path={`/portal/estimates/${est.id}`} />
        </section>
      ) : null}

      <EstimateEditor
        key={`${est.id}-${est.status}`}
        estimateId={est.id}
        editable={editable}
        taxRate={Number(p.tax_rate)}
        defaultMarkup={Number(settings?.default_markup_pct ?? 20)}
        catalog={(catalog ?? []) as CatalogItem[]}
        codes={(codes ?? []) as CostCode[]}
        types={(types ?? []) as CostType[]}
        initial={{
          title: est.title,
          scope: est.scope ?? "",
          terms: est.terms ?? "",
          lines: estLines.map((l) => ({
            id: l.id,
            group_name: l.group_name,
            catalog_item_id: l.catalog_item_id,
            cost_code_id: l.cost_code_id,
            cost_type_id: l.cost_type_id,
            name: l.name,
            description: l.description,
            quantity: Number(l.quantity),
            unit: l.unit,
            unit_cost: Number(l.unit_cost),
            markup_pct: Number(l.markup_pct),
            taxable: l.taxable,
            is_optional: l.is_optional,
            is_selected: l.is_selected,
            is_allowance: l.is_allowance,
          })),
        }}
      />

      {canSign ? (
        <details className="card no-print">
          <summary>Record an in-person signature</summary>
          <form action={signInPerson} className="stack" style={{ marginTop: "0.75rem" }}>
            <input type="hidden" name="id" value={est.id} />
            <p className="small muted">
              Use this when the client signed on paper or on your device. The record notes it was signed in person.
            </p>
            {optionalLines.length ? (
              <fieldset className="stack" style={{ border: "none", padding: 0 }}>
                <legend className="small muted">Options the client chose</legend>
                {optionalLines.map((l) => (
                  <label key={l.id} className="check">
                    <input type="checkbox" name="opt" value={l.id} defaultChecked={l.is_selected} /> {l.name} (
                    {money(linePrice(l))})
                  </label>
                ))}
              </fieldset>
            ) : null}
            <label>
              Client&apos;s name as signed
              <input name="signer_name" required />
            </label>
            <div>
              <button className="btn primary">Record signature</button>
            </div>
          </form>
        </details>
      ) : null}

      {canSign ? (
        <details className="card no-print">
          <summary>Mark as declined</summary>
          <form action={declineForClient} className="row" style={{ marginTop: "0.75rem" }}>
            <input type="hidden" name="id" value={est.id} />
            <input name="reason" placeholder="Reason (optional)" style={{ flex: 1 }} />
            <button className="btn danger">Mark declined</button>
          </form>
        </details>
      ) : null}

      {est.status !== "signed" ? (
        <details className="card no-print">
          <summary>Delete estimate</summary>
          <form action={deleteEstimate} className="row" style={{ marginTop: "0.75rem" }}>
            <input type="hidden" name="id" value={est.id} />
            <span className="small muted">Deletes this version and its lines.</span>
            <button className="btn danger">Delete estimate</button>
          </form>
        </details>
      ) : null}
    </>
  );
}
