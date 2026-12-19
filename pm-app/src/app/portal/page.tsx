import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { date, localDate, PROJECT_STATUS_LABEL, type ProjectStatus } from "@/lib/format";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { OwnerMoney } from "@/components/OwnerMoney";

export const metadata = { title: "Owner portal" };

export default async function PortalHome() {
  const supabase = await createClient();
  const jobs = await loadOwnerJobs(supabase);

  return (
    <>
      <div className="small muted">Owner portal</div>
      {jobs.length === 0 ? (
        <>
          <h1>Welcome</h1>
          <p className="muted">Nothing here yet. Your builder will send you your contract here.</p>
        </>
      ) : null}
      {jobs.map((j) => {
        const upcoming = j.tasks.filter((t) => t.status !== "done").slice(0, 5);
        return (
          <div key={j.id} className="stack" style={{ marginBottom: "2rem" }}>
            <div className="row">
              <div>
                <h1 style={{ margin: 0 }}>{j.name}</h1>
                {j.address ? <div className="small muted">{j.address}</div> : null}
              </div>
              <span className="spacer" />
              <span className={`badge ${j.status}`}>{PROJECT_STATUS_LABEL[j.status as ProjectStatus] ?? j.status}</span>
            </div>

            {j.needs.length ? (
              <section className="card stack owner-needs">
                <h2 style={{ margin: 0 }}>Needs you ({j.needs.length})</h2>
                {j.needs.map((n) => (
                  <div key={n.key} className="row owner-need">
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <strong>{n.label}</strong>
                      <div className="small muted">{n.detail}</div>
                    </div>
                    <Link className="btn primary" href={n.href}>{n.button}</Link>
                  </div>
                ))}
              </section>
            ) : (
              <p className="success" style={{ margin: 0 }}>You&apos;re all caught up. Nothing needs you right now.</p>
            )}

            <div className="grid-2">
              <section className="card stack">
                <h2 style={{ margin: 0 }}>Your contract</h2>
                <OwnerMoney
                  m={j.money}
                  signedNote={j.contract?.signed_at ? `signed ${date(localDate(j.contract.signed_at))}` : null}
                  proposed={j.contract && !j.contract.signed_at && j.contract.amount > 0 ? j.contract.amount : null}
                />
                <div className="row small">
                  <Link href="/portal/contract">Contract</Link>
                  <Link href="/portal/change-orders">Change orders</Link>
                  <Link href="/portal/invoices">Invoices</Link>
                </div>
              </section>
              <section className="card stack">
                <h2 style={{ margin: 0 }}>How the job is going</h2>
                {j.progress != null ? (
                  <>
                    <div className="owner-progress" role="img" aria-label={`${j.progress}% complete`}>
                      <div style={{ width: `${j.progress}%` }} />
                    </div>
                    <div className="small muted">
                      {j.progress}% complete{j.finish ? ` · finish expected ${date(j.finish)}` : ""}
                    </div>
                  </>
                ) : (
                  <p className="muted" style={{ margin: 0 }}>The schedule isn&apos;t set up yet.</p>
                )}
                {upcoming.length ? (
                  <table>
                    <tbody>
                      {upcoming.map((t) => (
                        <tr key={t.id}>
                          <td>{t.name}</td>
                          <td className="right small muted nowrap">{t.start_date ? `${date(t.start_date)} to ${date(t.end_date)}` : "Dates to be set"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
                <div className="row small">
                  <Link href="/portal/schedule">Full schedule</Link>
                  <Link href={`/portal/change-orders?ask=${j.id}#ask`}>Ask for a change</Link>
                </div>
              </section>
            </div>
          </div>
        );
      })}
    </>
  );
}
