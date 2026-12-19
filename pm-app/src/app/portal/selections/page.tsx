import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { loadOwnerJobs } from "@/lib/owner-portal";

export const metadata = { title: "Selections" };

export default async function PortalSelections() {
  const supabase = await createClient();
  const jobs = (await loadOwnerJobs(supabase)).filter((j) => j.selections > 0);
  return (
    <>
      <h1>Selections</h1>
      {jobs.length === 0 ? <p className="muted">No selections to make.</p> : null}
      {jobs.map((j) => (
        <section key={j.id} className="card row">
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0 }}>{j.name}</h2>
            <div className="small muted">{j.openSelections ? `${j.openSelections} waiting on you` : "All picked"}</div>
          </div>
          <Link className={`btn ${j.openSelections ? "primary" : ""}`} href={`/portal/selections/${j.id}`}>{j.openSelections ? "Pick" : "View"}</Link>
        </section>
      ))}
    </>
  );
}
