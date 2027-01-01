import { createClient } from "@/lib/supabase/server";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { OwnerWalkthrough } from "@/components/OwnerWalkthrough";

export const metadata = { title: "Walk-through list" };

const DONE: Record<string, string> = {
  added: "Added to the list. Your builder sees it.",
  reopened: "Back on the list. Your builder will take another look.",
  signed: "Thank you. The list is signed off.",
};

export default async function PortalWalkthrough({ searchParams }: { searchParams: Promise<{ done?: string; error?: string }> }) {
  const { done, error } = await searchParams;
  const jobs = (await loadOwnerJobs(await createClient())).filter((j) => j.walk);
  return (
    <>
      <h1>Walk-through list</h1>
      {error && <p className="error">{error}</p>}
      {done && DONE[done] ? <p className="success">{DONE[done]}</p> : null}
      {jobs.length === 0 ? <p className="muted">There&apos;s no list yet. It opens when the building is almost finished.</p> : null}
      {jobs.map((j) => <OwnerWalkthrough key={j.id} j={j} />)}
    </>
  );
}
