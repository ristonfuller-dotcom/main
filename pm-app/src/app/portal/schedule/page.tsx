import { createClient } from "@/lib/supabase/server";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { OwnerSchedule } from "@/components/OwnerSchedule";

export const metadata = { title: "Schedule" };

export default async function PortalSchedule() {
  const jobs = await loadOwnerJobs(await createClient());
  return (
    <>
      <h1>Schedule</h1>
      {jobs.length === 0 ? <p className="muted">Nothing here yet.</p> : null}
      {jobs.map((j) => <OwnerSchedule key={j.id} j={j} />)}
    </>
  );
}
