import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";
import { money, date, PROJECT_STATUSES, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/format";

export const metadata = { title: "Jobs" };

type Row = {
  id: string;
  number: number;
  name: string;
  status: ProjectStatus;
  address: string | null;
  contract_price: number | null;
  target_date: string | null;
  clients: { name: string } | null;
};

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status } = await searchParams;
  const supabase = await createClient();
  let query = supabase
    .from("projects")
    .select("id, number, name, status, address, contract_price, target_date, clients(name)")
    .order("created_at", { ascending: false });
  const filter = PROJECT_STATUSES.includes(status as ProjectStatus) ? (status as ProjectStatus) : null;
  if (filter) query = query.eq("status", filter);
  else if (status !== "all") query = query.not("status", "in", "(done,lost)");
  const [{ data, error }, showClient] = await Promise.all([query, clientFeaturesOn()]);
  const rows = (data ?? []) as unknown as Row[];

  return (
    <>
      <div className="page-head">
        <h1>Jobs</h1>
        <Link href="/projects/new" className="btn primary">
          New job
        </Link>
      </div>
      <div className="row" style={{ marginBottom: "0.75rem" }}>
        <Link className={`badge ${!status ? "bidding" : ""}`} href="/projects">
          Open
        </Link>
        {PROJECT_STATUSES.map((s) => (
          <Link key={s} className={`badge ${filter === s ? "bidding" : ""}`} href={`/projects?status=${s}`}>
            {PROJECT_STATUS_LABEL[s]}
          </Link>
        ))}
        <Link className={`badge ${status === "all" ? "bidding" : ""}`} href="/projects?status=all">
          All
        </Link>
      </div>
      {error ? <p className="error">{error.message}</p> : null}
      <div className="card table-wrap">
        {rows.length === 0 ? (
          <p className="muted">No jobs here yet. Press <Link href="/projects/new">New job</Link> to start one.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Job</th>
                {showClient && <th>Client</th>}
                <th>Status</th>
                {showClient && <th className="num">Contract</th>}
                <th className="hide-sm">Target</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td className="muted">{p.number}</td>
                  <td>
                    <Link href={`/projects/${p.id}`}>{p.name}</Link>
                    {p.address ? <div className="small muted">{p.address}</div> : null}
                  </td>
                  {showClient && <td>{p.clients?.name ?? <span className="muted">—</span>}</td>}
                  <td>
                    <span className={`badge ${p.status}`}>{PROJECT_STATUS_LABEL[p.status]}</span>
                  </td>
                  {showClient && <td className="num">{money(p.contract_price)}</td>}
                  <td className="hide-sm">{date(p.target_date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
