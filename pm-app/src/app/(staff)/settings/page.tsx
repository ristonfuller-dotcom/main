import { QuickBooksSection } from "./QuickBooksSection";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/format";
import type { CompanySettings, Profile } from "@/lib/types";
import { saveCompany, saveMyName, setRole } from "./actions";

export const metadata = { title: "Settings" };

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const { saved, error } = sp;
  const me = (await getProfile())!;
  const isOwner = me.role === "owner";
  const supabase = await createClient();
  const [{ data: company }, { data: people }] = await Promise.all([
    supabase.from("company_settings").select("*").single(),
    supabase.from("profiles").select("id, email, full_name, role, client_id").order("created_at"),
  ]);
  const c = company as CompanySettings;
  const team = ((people ?? []) as Profile[]).filter((p) => p.role !== "client");
  const ro = !isOwner;

  return (
    <>
      <h1>Settings</h1>
      {saved ? <p className="success">Saved.</p> : null}
      {error ? <p className="error">{error}</p> : null}

      <form action={saveMyName} className="card row">
        <label style={{ flex: 1 }}>
          Your name
          <input name="full_name" defaultValue={me.full_name ?? ""} />
        </label>
        <button className="btn" style={{ alignSelf: "flex-end" }}>
          Save
        </button>
      </form>

      <form action={saveCompany} className="card stack">
        <h2>Company (shows on proposals)</h2>
        {ro ? <p className="small muted">Only the owner can change these.</p> : null}
        <fieldset disabled={ro} style={{ border: "none", padding: 0, margin: 0 }}>
          <div className="form-grid">
            <label>
              Company name
              <input name="name" defaultValue={c.name} />
            </label>
            <label>
              Phone
              <input name="phone" defaultValue={c.phone ?? ""} />
            </label>
            <label>
              Email
              <input name="email" type="email" defaultValue={c.email ?? ""} />
            </label>
            <label>
              License number
              <input name="license_no" defaultValue={c.license_no ?? ""} />
            </label>
            <label className="wide">
              Address
              <input name="address" defaultValue={c.address ?? ""} />
            </label>
            <label>
              Default markup %
              <input name="default_markup_pct" type="number" step="0.01" defaultValue={c.default_markup_pct} />
            </label>
            <label>
              Default sales tax % for new projects
              <input
                name="default_tax_pct"
                type="number"
                step="0.001"
                min="0"
                defaultValue={Number((Number(c.default_tax_rate) * 100).toFixed(3))}
              />
            </label>
            <label className="wide">
              Default terms for new estimates
              <textarea name="default_terms" defaultValue={c.default_terms} />
            </label>
            <label className="wide">
              How clients pay you (shown on their invoices)
              <textarea name="payment_instructions" defaultValue={c.payment_instructions ?? ""} />
            </label>
            <label className="wide row" style={{ flexDirection: "row", fontWeight: 400 }}>
              <input type="checkbox" name="require_paperwork" defaultChecked={c.require_paperwork !== false} />
              Subs can&apos;t send an invoice until their insurance, workers comp and W-9 are in and not expired
            </label>
            <label className="wide row" style={{ flexDirection: "row", fontWeight: 400 }}>
              <input type="checkbox" name="require_waiver" defaultChecked={!!c.require_waiver} />
              Require a lien waiver before a sub invoice can be approved
            </label>
            <label className="wide row" style={{ flexDirection: "row", fontWeight: 400 }}>
              <input type="checkbox" name="retainage_enabled" defaultChecked={!!c.retainage_enabled} />
              Use retainage (hold back a % of each sub invoice until the work is done). Off unless you use it.
            </label>
            <label className="wide row" style={{ flexDirection: "row", fontWeight: 400 }}>
              <input type="checkbox" name="client_features" defaultChecked={!!c.client_features} />
              Show client features: clients, client estimates and price list, client invoices, change orders and selections. Off keeps
              the app to your own jobs. Nothing is deleted when it&apos;s off.
            </label>
          </div>
          {!ro ? (
            <div style={{ marginTop: "0.75rem" }}>
              <button className="btn primary">Save company</button>
            </div>
          ) : null}
        </fieldset>
      </form>

      <section className="card">
        <h2>Team</h2>
        <p className="small muted">
          Anyone who signs in with an email that isn&apos;t a client waits here until you give them a role. Crew can do
          everything except change these settings.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                {isOwner ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {team.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.full_name ?? p.email}
                    {p.full_name ? <div className="small muted">{p.email}</div> : null}
                  </td>
                  <td>{ROLE_LABEL[p.role]}</td>
                  {isOwner ? (
                    <td>
                      {p.id !== me.id ? (
                        <form action={setRole} className="row">
                          <input type="hidden" name="id" value={p.id} />
                          <select name="role" defaultValue={p.role}>
                            <option value="owner">Owner</option>
                            <option value="crew">Crew</option>
                            <option value="pending">No access</option>
                          </select>
                          <button className="btn small">Set</button>
                        </form>
                      ) : (
                        <span className="small muted">You</span>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <QuickBooksSection isOwner={isOwner} params={sp} />
      {isOwner && process.env.PM_LOCAL === "1" ? (
        <section className="card stack" id="backup">
          <h2 style={{ margin: 0 }}>Backup</h2>
          <p className="small muted" style={{ margin: 0 }}>
            One file with every job, bill, sub and uploaded PDF and photo. Keep a copy somewhere safe.
          </p>
          <div>
            <a className="btn" href="/exports/backup">Download a full backup</a>
          </div>
          <details>
            <summary>Restore from a backup</summary>
            <form action="/exports/backup" method="post" encType="multipart/form-data" className="stack" style={{ marginTop: 8 }}>
              <p className="small" style={{ margin: 0 }}>
                This replaces everything in this app with the backup. What&apos;s here now is set aside, not deleted.
                Everyone signs in again afterward.
              </p>
              <input type="file" name="backup" accept=".gz,.tgz,application/gzip" required aria-label="Backup file" />
              <label className="check">
                <input type="checkbox" name="confirm" /> Yes, replace everything with this backup.
              </label>
              <div>
                <button className="btn danger">Restore</button>
              </div>
            </form>
          </details>
        </section>
      ) : null}
    </>
  );
}
