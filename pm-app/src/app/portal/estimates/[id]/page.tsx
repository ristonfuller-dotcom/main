import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { createClient } from "@/lib/supabase/server";
import type { ClientEstimate, CompanySettings } from "@/lib/types";
import { SignPanel } from "./SignPanel";

export const metadata = { title: "Estimate" };

export default async function PortalEstimate({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; signed?: string }>;
}) {
  const { id } = await params;
  const { error, signed } = await searchParams;
  const supabase = await createClient();
  const [{ data, error: loadErr }, { data: company }] = await Promise.all([
    supabase.rpc("get_client_estimate", { p_estimate_id: id }),
    supabase.from("company_settings").select("*").single(),
  ]);
  if (loadErr || !data) notFound();
  const est = data as ClientEstimate;

  return (
    <>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <Link href="/portal/contract">← Contract</Link>
        <span className="spacer" />
        <PrintButton />
      </div>
      {error ? <p className="error">{error}</p> : null}
      {signed ? <p className="success">Thank you. Your signature is recorded. A copy is below.</p> : null}
      {est.status === "declined" ? <p className="notice">You declined this estimate.</p> : null}
      <SignPanel estimate={est} company={company as CompanySettings | null} />
    </>
  );
}
