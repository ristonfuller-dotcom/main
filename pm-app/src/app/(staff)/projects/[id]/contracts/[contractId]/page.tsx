import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { money, date } from "@/lib/format";
import { companyName, loadContract } from "@/lib/contract";
import { lastSigner } from "@/lib/signature";
import { waiverJobMissing } from "@/lib/waivers";
import { KeepForm } from "@/components/KeepForm";
import { OurSignature } from "@/components/OurSignature";
import { PropertyFields } from "@/components/PropertyFields";
import { ContractDoc, ContractStatus } from "@/components/ContractDoc";
import { ContractForm } from "@/components/ContractForm";
import { CompanyMissing } from "@/components/CompanyMissing";
import { PrintButton } from "@/components/PrintButton";
import { ContractChanges, type ContractChange } from "@/components/ContractChanges";
import { TradeRows } from "@/components/TradeRows";
import { tradesNamed } from "@/lib/qbo-trades";
import type { SplitPart } from "@/lib/bill-split";
import { addSubChangeOrder, closeSubChange, saveTradePrices, sendContract, signForCompany } from "../../../contract-actions";

export const metadata = { title: "Subcontract" };

export default async function StaffContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; contractId: string }>;
  searchParams: Promise<{ error?: string; ok?: string; edit?: string }>;
}) {
  const { id, contractId } = await params;
  const { error, ok, edit } = await searchParams;
  const supabase = await createClient();
  const c = await loadContract(supabase, contractId);
  if (!c || c.project_id !== id) notFound();
  const draft = !c.sent_at && !c.signed_at;
  const editing = !c.signed_at && (draft || edit === "1");
  const d = c.doc;
  const tasks = d.schedule;
  const subName = d.sub?.name ?? "the sub";
  const [{ data: changeRows }, { data: asked }, { data: scans }, me, { data: priced }, { data: job }, { data: subAsks }] = await Promise.all([
    supabase.rpc("sub_contract_changes", { p_contract: contractId }),
    supabase
      .from("change_orders")
      .select("id, number, title, description, sub_change, sub_asked_at, status, decline_reason")
      .eq("subcontract_id", contractId)
      .not("sub_asked_at", "is", null)
      .in("status", ["draft", "declined"])
      .order("number"),
    supabase.from("documents").select("id, file_name").eq("subcontract_id", contractId).order("created_at"),
    getProfile(),
    supabase.from("subcontracts").select("trade_prices").eq("id", contractId).maybeSingle(),
    supabase.from("projects").select("property_owner, address, legal_description").eq("id", id).maybeSingle(),
    supabase.from("sub_extra_requests").select("amount").eq("subcontract_id", contractId).eq("status", "open"),
  ]);
  const prices = (priced?.trade_prices as SplitPart[] | null) ?? null;
  const named = tradesNamed(d.title ?? "");
  // A change order or a new price moved the contract, and nobody said which trade it was.
  const off = prices ? Math.round((Number(c.amount) - prices.reduce((t, p) => t + Number(p.amount), 0)) * 100) / 100 : 0;
  const signer = await lastSigner(supabase, me?.full_name ?? null);
  const propertyMissing = waiverJobMissing(job ?? {});
  const us = companyName(d.company);
  const changes = (changeRows ?? []) as ContractChange[];
  const waiting = (asked ?? []) as { id: string; number: number; title: string; description: string | null; sub_change: number; sub_asked_at: string; status: string; decline_reason: string | null }[];
  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{d.job?.name}</Link> / <Link href={`/projects/${id}/scopes`}>Bids</Link>
      </div>
      <div className="page-head no-print">
        <h1>{d.title}: {d.sub?.name}</h1>
        <div className="row">
          {!editing && !c.signed_at && <Link className="btn" href={`/projects/${id}/contracts/${contractId}?edit=1`}>Change it</Link>}
          <a className="btn" href={`/exports/contract/${contractId}`} target="_blank" rel="noopener noreferrer">Open as PDF</a>
          <PrintButton />
        </div>
      </div>
      {error && <p className="error no-print">{error}</p>}
      {ok && <p className="success no-print">{ok}</p>}
      {draft && <CompanyMissing />}
      <div className="no-print">
        {draft ? (
          <section className="notice" style={{ marginBottom: "1rem" }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <strong>Draft.</strong> {d.sub?.name} can&apos;t see this yet. Fill in the scope and dates below, then send it to them to sign.
              </div>
              <details>
                <summary className="btn small">Send as it is</summary>
                <form action={sendContract} className="stack" style={{ marginTop: 8 }}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="contract_id" value={contractId} />
                  <PropertyFields missing={propertyMissing} required />
                  <OurSignature signer={signer} company={us} />
                  <div><button className="btn primary">Sign and send to sub</button></div>
                </form>
              </details>
            </div>
          </section>
        ) : (
          <ContractStatus
            contract={{ ...c, title: d.title }}
            subName={d.sub?.name ?? ""}
            projectId={id}
            back={`/projects/${id}/contracts/${contractId}`}
            scans={(scans ?? []) as { id: string; file_name: string }[]}
          />
        )}
        {!draft && !editing && !c.company_signed_at && c.signed_how !== "paper" && c.sign_required && (
          <form action={signForCompany} className="card stack">
            <input type="hidden" name="project_id" value={id} />
            <input type="hidden" name="contract_id" value={contractId} />
            <strong>This contract doesn&apos;t have our signature yet.</strong>
            <OurSignature signer={signer} company={us} />
            <div><button className="btn primary">Sign for {us}</button></div>
          </form>
        )}
      </div>
      {editing && (
        <>
          <h2 className="no-print">{draft ? "Fill in the contract" : "Change the contract"}</h2>
          {!draft && <p className="small muted no-print">The sub hasn&apos;t signed yet, so you can still change it. They get an email and sign the new version.</p>}
          <ContractForm
            projectId={id}
            contractId={contractId}
            sent={!draft}
            signer={signer}
            company={us}
            propertyMissing={propertyMissing}
            defaults={{
              title: d.title,
              amount: c.amount,
              scope_of_work: d.scope_of_work ?? d.scope?.description ?? null,
              start_date: d.start_date ?? tasks[0]?.start_date ?? null,
              finish_date: d.finish_date ?? (tasks.length ? tasks.map((t) => t.end_date).sort().at(-1)! : null),
              special_terms: d.special_terms,
              terms: d.terms,
            }}
          />
          <h2 className="no-print">What the sub will see</h2>
        </>
      )}
      {!draft && !editing && (
        <ContractChanges amount={c.amount} rows={changes}>
          {(subAsks?.length ?? 0) > 0 && (
            <p className="notice small" style={{ margin: 0 }}>
              {subName} asked for {money(subAsks!.reduce((t, r) => t + Number(r.amount), 0))} of extra work. <Link href="/bills#extra">Say yes or no in Bills</Link>.
            </p>
          )}
          {waiting.map((w) => (
            <div key={w.id} className="notice">
              <strong>{w.status === "declined" ? "The sub said no" : "Waiting for the sub to agree"}: {w.title}, {money(w.sub_change)}</strong>
              <div className="small">
                {w.status === "declined" ? `Their reason: ${w.decline_reason ?? ""}` : `Asked ${date(w.sub_asked_at)}. Nothing changes on the contract or the budget until they do.`}
              </div>
              {w.status === "draft" && (
                <form action={closeSubChange} className="row" style={{ marginTop: 6 }}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="contract_id" value={contractId} />
                  <input type="hidden" name="change_id" value={w.id} />
                  <input name="agreed_name" placeholder="Who agreed" aria-label="Who agreed, by text or on paper" />
                  <button className="btn small" name="outcome" value="agreed">They agreed another way</button>
                  <button className="btn small danger" name="outcome" value="back">Take it back</button>
                </form>
              )}
            </div>
          ))}
          <details>
            <summary className="btn small">Add a change order</summary>
            <form action={addSubChangeOrder} className="stack" style={{ marginTop: "0.75rem" }}>
              <input type="hidden" name="project_id" value={id} />
              <input type="hidden" name="contract_id" value={contractId} />
              <div className="form-grid">
                <label className="wide">What it&apos;s for<input name="title" required placeholder="Extra hose bibs at the garage" /></label>
                <label>Amount ($)<input name="amount" inputMode="decimal" required placeholder="1,250 or -500 for a credit" /></label>
                <label className="wide">Notes (optional)<input name="note" /></label>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                {c.signed_at
                  ? <>{subName} gets an email and says yes or no in their portal. Once they agree, the contract, the job&apos;s budget and its committed cost all move. Use a minus sign for a credit.</>
                  : <>Adds to {subName}&apos;s contract right away (use a minus sign for a credit). The job&apos;s budget and committed cost move with it, and it shows on the contract they sign.</>}
              </p>
              <div><button className="btn primary">{c.signed_at ? "Ask the sub to agree" : "Add change order"}</button></div>
            </form>
          </details>
        </ContractChanges>
      )}
      <details className="card no-print" open={off !== 0 || (!prices && named.length > 1)} id="trades">
        <summary><strong>Prices by trade</strong>{prices ? `: ${prices.map((p) => `${p.account} ${money(p.amount)}`).join(", ")}` : ""}</summary>
        <form action={saveTradePrices} className="stack" style={{ marginTop: 8, maxWidth: 420 }}>
          <input type="hidden" name="project_id" value={id} />
          <input type="hidden" name="contract_id" value={contractId} />
          {off !== 0 && <p className="error" style={{ margin: 0 }}>The contract is now {money(c.amount)}, {money(Math.abs(off))} {off > 0 ? "more" : "less"} than these add up to. Put the difference on the right trade.</p>}
          <div className="small muted">
            For a contract that covers more than one trade, like framing, siding and roofing. A typed invoice with a price on each line splits itself.
            Set these once for a sub whose invoices don&apos;t, like handwritten ones: their bills are then shared by what&apos;s left on each trade, for you to check. Leave one amount blank and it gets the rest of {money(c.amount)}. The contract&apos;s wording doesn&apos;t change.
          </div>
          <TradeRows parts={prices} suggest={named.length > 1 ? named : []} />
          <div><button className="btn">Save prices</button></div>
        </form>
      </details>
      <ContractDoc c={c} />
      <KeepForm />
    </>
  );
}
