import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createProject } from "../actions";
import { ProjectFields } from "../ProjectForm";
import { clientFeaturesOn } from "@/lib/settings";

export const metadata = { title: "New job" };

export default async function NewProjectPage({
  searchParams,
}: {
  searchParams: Promise<{ client?: string; error?: string }>;
}) {
  const { client, error } = await searchParams;
  const supabase = await createClient();
  const [{ data: clients }, { data: settings }, showClient] = await Promise.all([
    supabase.from("clients").select("id, name").order("name"),
    supabase.from("company_settings").select("default_tax_rate").single(),
    clientFeaturesOn(),
  ]);
  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link>
      </div>
      <h1>New job</h1>
      {error ? <p className="error">{error}</p> : null}
      <p className="card row" style={{ justifyContent: "space-between" }}>
        <span>Building something like a past job? Start from it: packages, schedule and a starting budget come along.</span>
        <Link className="btn" href="/projects/new/like">Start from a past job</Link>
      </p>
      <form action={createProject} className="card stack">
        <ProjectFields
          clients={clients ?? []}
          defaultTaxRate={Number(settings?.default_tax_rate ?? 0)}
          allowNewClient
          defaultClientId={client}
          showClient={showClient}
        />
        <p className="small muted" style={{ margin: 0 }}>Next you&apos;ll pick the trades to bid out and upload the plans.</p>
        <div className="row">
          <button className="btn primary" type="submit">
            Create job
          </button>
          <Link className="btn" href="/projects">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
