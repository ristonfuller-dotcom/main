import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, money, ESTIMATE_STATUS_LABEL } from "@/lib/format";
import { KIND_LABEL, loadOwnerJobs } from "@/lib/owner-portal";

export const metadata = { title: "Contract" };

export default async function PortalContracts() {
  const supabase = await createClient();
  const jobs = await loadOwnerJobs(supabase);
  return (
    <>
      <h1>Contract</h1>
      {jobs.length === 0 ? <p className="muted">Nothing here yet.</p> : null}
      {jobs.map((j) => (
        <section key={j.id} className="card stack">
          <h2 style={{ margin: 0 }}>{j.name}</h2>
          {j.contract ? (
            <div className="row">
              <div style={{ flex: 1, minWidth: 200 }}>
                <strong>Construction contract</strong> · {KIND_LABEL[j.contract.kind]}
                {j.contract.amount > 0 ? `, ${money(j.contract.amount)}` : ""}
                <div className="small muted">
                  {j.contract.signed_at ? `Signed by ${j.contract.signed_name} on ${date(j.contract.signed_at)}` : `Sent ${date(j.contract.sent_at)}, ready for your signature`}
                </div>
              </div>
              <Link className={`btn ${j.contract.signed_at ? "" : "primary"}`} href={`/portal/contract/${j.contract.id}`}>
                {j.contract.signed_at ? "View or print" : "Read and sign"}
              </Link>
            </div>
          ) : (
            <p className="muted" style={{ margin: 0 }}>Your builder hasn&apos;t sent a contract here yet.</p>
          )}
          {j.estimates.length ? (
            <>
              <h3 style={{ marginBottom: 0 }}>Proposals</h3>
              <table>
                <tbody>
                  {[...j.estimates]
                    .sort((a, b) => b.version - a.version)
                    .map((e) => (
                      <tr key={e.id}>
                        <td>
                          <Link href={`/portal/estimates/${e.id}`}>{e.title}</Link> <span className="small muted">v{e.version}</span>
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
            </>
          ) : null}
        </section>
      ))}
    </>
  );
}
