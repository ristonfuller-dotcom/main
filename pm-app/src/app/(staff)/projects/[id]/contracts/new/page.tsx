import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { companyName } from "@/lib/contract";
import { lastSigner } from "@/lib/signature";
import { waiverJobMissing } from "@/lib/waivers";
import { KeepForm } from "@/components/KeepForm";
import { ContractForm } from "@/components/ContractForm";

export const metadata = { title: "New subcontract" };

/** Write a subcontract from scratch: pick the sub, type the work, price, scope and dates. */
export default async function NewContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; sub?: string }>;
}) {
  const { id } = await params;
  const { error, sub } = await searchParams;
  const supabase = await createClient();
  const { data: project } = await supabase.from("projects").select("id, name, signing_company, property_owner, address, legal_description").eq("id", id).maybeSingle();
  if (!project) notFound();
  const [{ data: subs }, { data: lines }, { data: tasks }, { data: company }, me] = await Promise.all([
    supabase.from("subs").select("id, name, trade").order("name"),
    supabase.from("budget_lines").select("id, name, category").eq("project_id", id).order("sort"),
    sub
      ? supabase.from("schedule_tasks").select("start_date, end_date").eq("project_id", id).eq("sub_id", sub).order("start_date")
      : Promise.resolve({ data: [] as { start_date: string; end_date: string }[] }),
    supabase.from("company_settings").select("name").maybeSingle(),
    getProfile(),
  ]);
  const signer = await lastSigner(supabase, me?.full_name ?? null);
  const picked = (subs ?? []).find((s) => s.id === sub);
  const t = (tasks ?? []) as { start_date: string; end_date: string }[];
  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> / <Link href={`/projects/${id}/scopes`}>Bids</Link>
      </div>
      <div className="page-head"><h1>New subcontract</h1></div>
      <p className="muted" style={{ marginTop: 0 }}>
        Fill in the work, price, scope and dates. Save it as a draft to look it over, or send it to the sub to sign in their portal.
      </p>
      {error && <p className="error">{error}</p>}
      <ContractForm
        projectId={id}
        signer={signer}
        propertyMissing={waiverJobMissing(project)}
        company={(project.signing_company as string | null) || companyName(company as { name: string | null } | null)}
        subs={(subs ?? []).map((s) => ({ id: s.id as string, name: `${s.name as string}${s.trade ? ` (${s.trade as string})` : ""}` }))}
        lines={(lines ?? []).map((l) => ({ id: l.id as string, name: ((l.category as string) || (l.name as string)) }))}
        defaults={{
          sub_id: picked ? (picked.id as string) : null,
          title: (picked?.trade as string | undefined) ?? null,
          start_date: t[0]?.start_date ?? null,
          finish_date: t.length ? t.map((x) => x.end_date).sort().at(-1)! : null,
        }}
      />
      <KeepForm />
    </>
  );
}
