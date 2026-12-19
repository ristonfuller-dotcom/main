import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { OwnerContractDoc } from "@/components/OwnerContractDoc";
import { createClient } from "@/lib/supabase/server";
import type { OwnerContract } from "@/lib/owner-portal";
import { clientSignOwnerContract } from "../../actions";

export const metadata = { title: "Your contract" };

export default async function PortalContract({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; signed?: string }>;
}) {
  const { id } = await params;
  const { error, signed } = await searchParams;
  const supabase = await createClient();
  const { data: row } = await supabase.from("owner_contracts").select("*").eq("id", id).maybeSingle();
  if (!row) notFound();
  const c = row as OwnerContract;
  const [{ data: project }, { data: company }] = await Promise.all([
    supabase.from("projects").select("name, address, client_id").eq("id", c.project_id).maybeSingle(),
    supabase.from("company_settings").select("name, phone, email, address").maybeSingle(),
  ]);
  const { data: owner } = project?.client_id
    ? await supabase.from("clients").select("name, email, phone, address").eq("id", project.client_id as string).maybeSingle()
    : { data: null };

  return (
    <>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <Link href="/portal/contract">← Contract</Link>
        <span className="spacer" />
        <PrintButton />
      </div>
      {error && <p className="error">{error}</p>}
      {signed && <p className="success">Thank you. Your contract is signed. You can print or save a copy any time from this page.</p>}
      {!c.signed_at && (
        <div className="banner-bad no-print">
          <div className="banner-title">Please read and sign your contract</div>
          <div>Read it below. Sign at the bottom with your full name.</div>
        </div>
      )}
      <OwnerContractDoc
        c={c}
        company={company as { name: string | null; phone: string | null; email: string | null; address: string | null } | null}
        owner={owner as { name: string; email: string | null; phone: string | null; address: string | null } | null}
        job={project ? { name: project.name as string, address: project.address as string | null } : null}
      />
      {!c.signed_at && (
        <form action={clientSignOwnerContract} className="card stack no-print" id="sign">
          <h2 style={{ margin: 0 }}>Sign this contract</h2>
          <input type="hidden" name="id" value={c.id} />
          <label>
            Your full name
            <input name="signer_name" required autoComplete="name" />
          </label>
          <label className="check">
            <input type="checkbox" name="agree" required /> I have read this contract and agree to it. Typing my name is my signature.
          </label>
          <div>
            <button className="btn primary">Sign contract</button>
          </div>
        </form>
      )}
    </>
  );
}
