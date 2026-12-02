import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { importJobCost, importLedger } from "./actions";

export const metadata = { title: "Import" };

export default async function ImportPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; jobs?: string }>;
}) {
  const { error, jobs } = await searchParams;
  const supabase = await createClient();
  const { data: projects } = await supabase.from("projects").select("id, name").order("name");
  const imported = jobs ? (projects ?? []).filter((p) => jobs.split(",").includes(p.id)) : [];

  return (
    <>
      <h1>Import from Yardi</h1>
      <p className="muted">Export the report from Yardi as Excel (.xlsx) and upload it here. You can import again any time; the newest file replaces the older numbers.</p>
      {error ? <p className="error">{error}</p> : null}
      {imported.length ? (
        <div className="success">
          Imported {imported.length} job{imported.length > 1 ? "s" : ""}:{" "}
          {imported.map((p, i) => (
            <span key={p.id}>
              {i ? ", " : ""}
              <Link href={`/projects/${p.id}/budget`}>{p.name}</Link>
            </span>
          ))}
        </div>
      ) : null}

      <div className="grid-2" style={{ marginTop: "1rem" }}>
        <form action={importJobCost} className="card stack">
          <h2>Job Cost Summary</h2>
          <p className="small muted">
            One project per job in the report. Each category becomes a budget line with its budget, contract amount
            (committed) and billed to date (actual cost). Jobs are matched by name, so a newer report updates them.
          </p>
          <input type="file" name="file" accept=".xlsx" required />
          <div>
            <button className="btn primary">Import job cost report</button>
          </div>
        </form>

        <form action={importLedger} className="card stack">
          <h2>Payee Ledger</h2>
          <p className="small muted">
            Every bill becomes an actual cost with its vendor and date. Costs are sorted into categories by vendor; you
            can fix the ones it can&apos;t place, and it remembers for next time. Good for loading finished jobs for the bid
            helper.
          </p>
          <input type="file" name="file" accept=".xlsx" required />
          <label>
            Add to project
            <select name="project_id" defaultValue="">
              <option value="">New project (named after the ledger)</option>
              {(projects ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            New project name (optional)
            <input name="new_project_name" placeholder="Harbor View Estates" />
          </label>
          <label className="check">
            <input type="checkbox" name="job_cost_only" defaultChecked /> Job cost only (recommended). Brings in the
            Buildings account plus loan interest, small loan and inspection fees, builders risk and liability
            insurance, property tax and licenses. Leaves out card payments (the purchases are already counted), loan
            draws, owner money and rental operating costs. Bills entered twice are skipped and listed for you.
          </label>
          <p className="muted small">Importing the same job again replaces its last ledger import.</p>
          <div>
            <button className="btn primary">Import payee ledger</button>
          </div>
        </form>
      </div>
    </>
  );
}
