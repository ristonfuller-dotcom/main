import { createClient } from "@/lib/supabase/server";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { OwnerHome, type OwnerContact } from "@/components/OwnerHome";

export const metadata = { title: "Owner portal" };

export default async function PortalHome() {
  const supabase = await createClient();
  const [jobs, { data: company }] = await Promise.all([loadOwnerJobs(supabase), supabase.from("company_settings").select("name, phone, email").maybeSingle()]);
  return (
    <>
      <div className="small muted">Owner portal</div>
      {jobs.length === 0 ? (
        <>
          <h1>Welcome</h1>
          <p className="muted">Nothing here yet. Your builder will send you your contract here.</p>
        </>
      ) : null}
      {jobs.map((j) => <OwnerHome key={j.id} j={j} contact={company as OwnerContact} />)}
    </>
  );
}
