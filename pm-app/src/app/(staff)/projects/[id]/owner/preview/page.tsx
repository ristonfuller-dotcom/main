import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { OwnerHome, type OwnerContact } from "@/components/OwnerHome";
import { OwnerWalkthrough } from "@/components/OwnerWalkthrough";
import { OwnerSchedule } from "@/components/OwnerSchedule";

export const metadata = { title: "What the owner sees" };

/** Look only: the owner's Home and Schedule for this job, from the same code their portal uses. */
export default async function OwnerPreview({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const { id } = await params;
  const supabase = await createClient();
  const [[j], { data: company }] = await Promise.all([loadOwnerJobs(supabase, id), supabase.from("company_settings").select("name, phone, email").maybeSingle()]);
  if (!j) notFound();
  return (
    <>
      <div className="page-head">
        <h1>What the owner sees</h1>
        <Link className="btn" href={`/projects/${id}/owner`}>Back to Owner portal</Link>
      </div>
      <p className="small muted">This is the owner&apos;s Home page, Schedule and walk-through list for this job right now. It&apos;s look only, so the buttons don&apos;t work here.</p>
      <div className="owner-preview" inert>
        <OwnerHome j={j} contact={company as OwnerContact} />
        <h1>Schedule</h1>
        <OwnerSchedule j={j} />
        {j.walk ? <h1>Walk-through list</h1> : null}
        <OwnerWalkthrough j={j} />
      </div>
    </>
  );
}
