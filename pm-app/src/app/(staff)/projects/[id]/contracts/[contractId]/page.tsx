import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadContract } from "@/lib/contract";
import { ContractDoc, ContractStatus } from "@/components/ContractDoc";
import { ContractForm } from "@/components/ContractForm";
import { CompanyMissing } from "@/components/CompanyMissing";
import { PrintButton } from "@/components/PrintButton";
import { ContractChanges, changesTotal, type ContractChange } from "@/components/ContractChanges";
import { addSubChangeOrder, sendContract } from "../../../contract-actions";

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
  const tasks = c.schedule;
  const { data: changeRows } = await supabase.rpc("sub_contract_changes", { p_contract: contractId });
  const changes = (changeRows ?? []) as ContractChange[];
  const coSum = changesTotal(changes);
  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{c.job?.name}</Link> / <Link href={`/projects/${id}/scopes`}>Bids</Link>
      </div>
      <div className="page-head no-print">
        <h1>{c.title}: {c.sub?.name}</h1>
        <div className="row">
          {!editing && !c.signed_at && <Link className="btn" href={`/projects/${id}/contracts/${contractId}?edit=1`}>Change it</Link>}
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
                <strong>Draft.</strong> {c.sub?.name} can&apos;t see this yet. Fill in the scope and dates below, then send it to them to sign.
              </div>
              <form action={sendContract}>
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="contract_id" value={contractId} />
                <button className="btn small">Send as it is</button>
              </form>
            </div>
          </section>
        ) : (
          <ContractStatus contract={c} subName={c.sub?.name ?? ""} projectId={id} back={`/projects/${id}/contracts/${contractId}`} />
        )}
      </div>
      {editing && (
        <>
          <h2 className="no-print">{draft ? "Fill in the contract" : "Change the contract"}</h2>
          {!draft && <p className="small muted no-print">The sub hasn&apos;t signed yet, so you can still change it. They&apos;ll see the new version in their portal.</p>}
          <ContractForm
            projectId={id}
            contractId={contractId}
            sent={!draft}
            defaults={{
              title: c.title,
              amount: c.amount,
              scope_of_work: c.scope_of_work ?? c.scope?.description ?? null,
              start_date: c.start_date ?? tasks[0]?.start_date ?? null,
              finish_date: c.finish_date ?? (tasks.length ? tasks.map((t) => t.end_date).sort().at(-1)! : null),
              special_terms: c.special_terms,
              terms: c.terms,
            }}
          />
          <h2 className="no-print">What the sub will see</h2>
        </>
      )}
      {!draft && !editing && (
        <ContractChanges amount={c.amount} rows={changes}>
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
                Adds to {c.sub?.name ?? "the sub"}&apos;s contract right away (use a minus sign for a credit). The job&apos;s budget
                and committed cost move with it, and the sub sees it on their contract page.
              </p>
              <div><button className="btn primary">Add change order</button></div>
            </form>
          </details>
        </ContractChanges>
      )}
      {/* The agreement shows the price that was signed; change orders are listed above. */}
      <ContractDoc c={{ ...c, amount: Math.round((c.amount - coSum) * 100) / 100 }} />
    </>
  );
}
