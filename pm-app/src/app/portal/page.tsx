import { createClient } from "@/lib/supabase/server";
import { loadOwnerJobs } from "@/lib/owner-portal";
import Link from "next/link";
import { todayLocal } from "@/lib/format";
import { loadOwnerWarranties } from "@/lib/owner-warranty";
import { warrantyStatus } from "@/lib/warranty";
import { OwnerHome, type OwnerContact } from "@/components/OwnerHome";

export const metadata = { title: "Owner portal" };

export default async function PortalHome() {
  const supabase = await createClient();
  const [jobs, { data: company }, warranties] = await Promise.all([loadOwnerJobs(supabase), supabase.from("company_settings").select("name, phone, email").maybeSingle(), loadOwnerWarranties()]);
  const today = todayLocal();
  return (
    <>
      <div className="small muted">Owner portal</div>
      {jobs.length === 0 ? <h1>Welcome</h1> : null}
      {jobs.length === 0 && !warranties.length ? (
        <>
          <p className="muted">Nothing here yet. Your builder will send you your contract here.</p>
        </>
      ) : null}
      {warranties.map((w) => {
        const s = warrantyStatus(w.closed_on, w.ends_on, today);
        const open = w.reports.filter((r) => !r.done).length;
        return (
          <section key={w.id} className="card row">
            <div style={{ flex: 1, minWidth: 200 }}>
              <strong>Warranty: {w.job}{w.unit ? `, ${w.unit}` : ""}</strong>
              <div className="small muted">{s.text}{open ? ` · ${open} being fixed` : ""}</div>
            </div>
            <Link className="btn" href="/portal/warranty">{s.state === "over" ? "See it" : "Report a problem"}</Link>
          </section>
        );
      })}
      {jobs.map((j) => <OwnerHome key={j.id} j={j} contact={company as OwnerContact} />)}
    </>
  );
}
