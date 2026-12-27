import Link from "next/link";
import { redirect } from "next/navigation";
import { aiEnabled } from "@/lib/ai-writeup";
import { factsForJob } from "@/lib/ballpark";
import { loadBallpark } from "@/lib/ballpark-load";
import { createClient } from "@/lib/supabase/server";
import { Questionnaire } from "../Questionnaire";

export const metadata = { title: "Add a building" };

export default async function NewBuildingPage({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  const { job: jobId } = await searchParams;
  const { buildings, jobs } = await loadBallpark(await createClient());
  const already = jobId ? buildings.find((b) => b.projectId === jobId) : null;
  if (already) redirect(`/ballpark/${already.id}`);
  const job = jobs.find((j) => j.id === jobId) ?? null;
  const taken = new Set(buildings.map((b) => b.projectId));
  return (
    <>
      <p className="small">
        <Link href="/ballpark">Ballpark</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{job ? `Questions for ${job.name}` : "Add a building"}</h1>
          <p className="muted small" style={{ margin: "0.25rem 0 0" }}>
            Scan the plans or look up the lot to fill in what they can, then answer the rest. Only square feet is needed.
          </p>
        </div>
      </div>
      <Questionnaire
        name=""
        projectId={job?.id ?? null}
        facts={job ? factsForJob({}, job) : {}}
        jobs={jobs.filter((j) => !taken.has(j.id)).map((j) => ({ id: j.id, name: j.name, address: j.address }))}
        canScan={aiEnabled()}
      />
    </>
  );
}
