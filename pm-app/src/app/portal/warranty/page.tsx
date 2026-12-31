import { createClient } from "@/lib/supabase/server";
import { date, todayLocal } from "@/lib/format";
import { loadOwnerWarranties } from "@/lib/owner-warranty";
import { warrantyStatus } from "@/lib/warranty";
import { clientReportProblem } from "../actions";

export const metadata = { title: "Warranty" };

export default async function PortalWarranty({ searchParams }: { searchParams: Promise<{ sent?: string; error?: string }> }) {
  const { sent, error } = await searchParams;
  const supabase = await createClient();
  const [warranties, { data: company }] = await Promise.all([loadOwnerWarranties(), supabase.from("company_settings").select("phone").maybeSingle()]);
  const phone = (company?.phone as string | null)?.trim();
  const today = todayLocal();
  return (
    <>
      <h1>Warranty</h1>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Sent. Your builder has it, and you&apos;ll see here when it&apos;s fixed.</p>}
      {warranties.length === 0 ? <p className="muted">Nothing here yet.</p> : null}
      {warranties.map((w) => {
        const s = warrantyStatus(w.closed_on, w.ends_on, today);
        return (
          <section key={w.id} className="card stack">
            <div className="row">
              <h2 style={{ margin: 0 }}>{w.job}{w.unit ? `, ${w.unit}` : ""}</h2>
              <span className="spacer" />
              <span className={`badge ${s.state === "on" ? "signed" : s.state === "over" ? "done" : "open"}`}>{s.text}</span>
            </div>
            {w.address ? <div className="small muted">{w.address}</div> : null}
            {w.reports.length ? (
              <ul className="owner-steps">
                {w.reports.map((r) => (
                  <li key={r.id}>
                    <span>{r.title}<span className="small muted">{r.location ? ` · ${r.location}` : ""}{r.reported_on ? ` · Reported ${date(r.reported_on)}` : ""}</span></span>
                    {r.done ? <span className="badge signed">Fixed</span> : <span className="badge open">With your builder</span>}
                  </li>
                ))}
              </ul>
            ) : null}
            {s.state === "over" ? null : (
              <form action={clientReportProblem} className="stack">
                <h3 style={{ margin: 0 }}>Report a problem</h3>
                <input type="hidden" name="sale_id" value={w.id} />
                <label>What&apos;s wrong<input name="title" required maxLength={300} placeholder="Kitchen faucet drips" /></label>
                <label>Where (optional)<input name="location" maxLength={200} placeholder="Upstairs kitchen" /></label>
                <label>Anything else (optional)<textarea name="details" rows={2} maxLength={4000} placeholder="When it started, and a good time to come by" /></label>
                <div><button className="btn primary">Send it</button></div>
                {phone ? <p className="small" style={{ margin: 0 }}>Water leaking or no heat? Don&apos;t wait: <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>call {phone}</a>.</p> : null}
              </form>
            )}
          </section>
        );
      })}
    </>
  );
}
