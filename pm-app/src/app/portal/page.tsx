import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { ESTIMATE_STATUS_LABEL, PROJECT_STATUS_LABEL, date, money, type ProjectStatus } from "@/lib/format";

export const metadata = { title: "My projects" };

type Row = {
  id: string;
  name: string;
  address: string | null;
  status: ProjectStatus;
  contract_price: number | null;
  estimates: { id: string; title: string; version: number; status: string; sent_at: string | null }[];
};

export default async function PortalHome() {
  const supabase = await createClient();
  // Row-level security limits this to the signed-in client's own projects and sent estimates.
  const { data } = await supabase
    .from("projects")
    .select("id, name, address, status, contract_price, estimates(id, title, version, status, sent_at)")
    .order("created_at", { ascending: false });
  const projects = (data ?? []) as Row[];

  return (
    <>
      <h1>My projects</h1>
      {projects.length === 0 ? <p className="muted">Nothing here yet. Your contractor will send you an estimate.</p> : null}
      {projects.map((p) => (
        <section key={p.id} className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <div>
              <h2 style={{ marginBottom: 0 }}>{p.name}</h2>
              {p.address ? <div className="small muted">{p.address}</div> : null}
            </div>
            <div className="right">
              <span className={`badge ${p.status}`}>{PROJECT_STATUS_LABEL[p.status]}</span>
              {p.contract_price ? <div className="small">Contract {money(p.contract_price)}</div> : null}
            </div>
          </div>
          {p.estimates.length ? (
            <table style={{ marginTop: "0.75rem" }}>
              <tbody>
                {[...p.estimates]
                  .sort((a, b) => b.version - a.version)
                  .map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/portal/estimates/${e.id}`}>{e.title}</Link>{" "}
                        <span className="small muted">v{e.version}</span>
                      </td>
                      <td>
                        <span className={`badge ${e.status}`}>
                          {e.status === "sent" || e.status === "viewed" ? "Ready to sign" : ESTIMATE_STATUS_LABEL[e.status]}
                        </span>
                      </td>
                      <td className="small muted hide-sm">{date(e.sent_at)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          ) : (
            <p className="small muted" style={{ marginTop: "0.5rem" }}>
              No estimates yet.
            </p>
          )}
        </section>
      ))}
    </>
  );
}
