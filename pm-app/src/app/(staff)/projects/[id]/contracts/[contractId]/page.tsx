import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadContract } from "@/lib/contract";
import { ContractDoc, ContractStatus } from "@/components/ContractDoc";
import { ContractForm } from "@/components/ContractForm";
import { PrintButton } from "@/components/PrintButton";
import { sendContract } from "../../../contract-actions";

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
      <ContractDoc c={c} />
    </>
  );
}
