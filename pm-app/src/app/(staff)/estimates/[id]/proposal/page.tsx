import Link from "next/link";
import { notFound } from "next/navigation";
import { ProposalView } from "@/components/ProposalView";
import { PrintButton } from "@/components/PrintButton";
import { createClient } from "@/lib/supabase/server";
import type { ClientEstimate, CompanySettings } from "@/lib/types";

export const metadata = { title: "Proposal" };

export default async function ProposalPreview({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const [{ data, error }, { data: company }] = await Promise.all([
    supabase.rpc("get_client_estimate", { p_estimate_id: id }),
    supabase.from("company_settings").select("*").single(),
  ]);
  if (error || !data) notFound();
  return (
    <>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <Link href={`/estimates/${id}`}>← Back to estimate</Link>
        <span className="spacer" />
        <span className="small muted">This is what the client sees.</span>
        <PrintButton />
      </div>
      <ProposalView estimate={data as ClientEstimate} company={company as CompanySettings | null} />
    </>
  );
}
