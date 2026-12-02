import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadContract } from "@/lib/contract";
import { ContractDoc, ContractStatus } from "@/components/ContractDoc";
import { PrintButton } from "@/components/PrintButton";

export const metadata = { title: "Subcontract" };

export default async function StaffContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; contractId: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { id, contractId } = await params;
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const c = await loadContract(supabase, contractId);
  if (!c || c.project_id !== id) notFound();
  return (
    <>
      <div className="crumbs no-print">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{c.job?.name}</Link> / <Link href={`/projects/${id}/scopes`}>Bids</Link>
      </div>
      <div className="page-head no-print">
        <h1>{c.title}</h1>
        <PrintButton />
      </div>
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      <div className="no-print">
        <ContractStatus contract={c} subName={c.sub?.name ?? ""} projectId={id} back={`/projects/${id}/contracts/${contractId}`} />
      </div>
      <ContractDoc c={c} />
    </>
  );
}
