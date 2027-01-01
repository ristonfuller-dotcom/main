import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { OwnerContractDoc } from "@/components/OwnerContractDoc";
import { createClient } from "@/lib/supabase/server";
import { loadOwnerContract } from "@/lib/owner-contract";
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
  const view = await loadOwnerContract(supabase, c);
  if (!view) notFound();

  return (
    <>
      <div className="row no-print" style={{ marginBottom: "0.75rem" }}>
        <Link href="/portal/contract">← Contract</Link>
        <span className="spacer" />
        <a className="btn" href={`/exports/owner-contract/${id}`} target="_blank" rel="noopener noreferrer">Open as PDF</a>
        <PrintButton />
      </div>
      {error && <p className="error">{error}</p>}
      {signed && <p className="success">Thank you. Your contract is signed. We emailed you a copy, and you can print or save one any time from this page.</p>}
      {!c.signed_at && (
        <div className="banner-bad no-print">
          <div className="banner-title">Please read and sign your contract</div>
          <div>Read it below. Sign at the bottom with your full name.</div>
        </div>
      )}
      <OwnerContractDoc view={view} />
      {!c.signed_at && (
        <form action={clientSignOwnerContract} className="card stack no-print" id="sign">
          <h2 style={{ margin: 0 }}>Sign this contract</h2>
          <input type="hidden" name="id" value={c.id} />
          <label>
            Your full name
            <input name="signer_name" required autoComplete="name" />
          </label>
          <input type="hidden" name="seen" value={view.seen} />
          <label>
            Your title, if you sign for a company or someone else
            <input name="signer_title" placeholder="e.g. Manager" />
          </label>
          <label className="check">
            <input type="checkbox" name="agree" required /> I have read this contract, I agree to it, and I&apos;m allowed to sign it. Typing my name is my signature.
          </label>
          <div>
            <button className="btn primary">Sign contract</button>
          </div>
        </form>
      )}
    </>
  );
}
