import { QuickBooksSection } from "./QuickBooksSection";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/format";
import type { CompanySettings, Profile } from "@/lib/types";
import { addPerson, makePersonLink, saveCompany, saveMyName, saveSubRules, setRole } from "./actions";
import { emailReady } from "@/lib/notify";
import { date } from "@/lib/format";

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
  const [{ data: company }, { data: mails }, { data: subNames }, { data: people }] = await Promise.all([
    supabase.from("company_settings").select("*").single(),
    supabase.from("email_log").select("id, created_at, kind, to_email, subject, body, status, detail, sub_id").order("created_at", { ascending: false }).limit(60),
    supabase.from("subs").select("id, name"),
    supabase.from("profiles").select("id, email, full_name, role, client_id").order("created_at"),
  ]);
  const c = company as CompanySettings;
  const team = ((people ?? []) as Profile[]).filter((p) => p.role !== "client");
  const ro = !isOwner;
  const isOnlineApp = process.env.PM_LOCAL === "1" && process.env.PM_ONLINE === "1";
  const mail = emailReady();
  const subName = new Map((subNames ?? []).map((x) => [x.id as string, x.name as string]));
  const MAIL_STATUS: Record<string, string> = { sent: "Sent", not_sent: "Not sent", failed: "Failed" };

  return (
    <>
      <h1>Settings</h1>
      {saved ? <p className="success">Saved.</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {sp.link ? (
        <div className="notice stack" style={{ marginBottom: "1rem" }}>
          <strong>Added. Sign-in link for {sp.for}</strong>
          <input readOnly value={sp.link} aria-label="Sign-in link" />
          <span className="small">
            Copy it and text or email it to them. It works once and expires in 7 days. After that they can ask for a
            new one on the sign-in page, or you can make another under Team.
          </span>
        </div>
      ) : null}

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

      <form action={saveSubRules} className="card stack" id="subs">
        <h2 style={{ margin: 0 }}>Subs: emails, contracts and paying</h2>
        <fieldset disabled={ro} style={{ border: "none", padding: 0, margin: 0 }} className="stack">
          <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}>
            <input type="checkbox" name="email_subs" defaultChecked={c.email_subs !== false} />
            Email subs automatically: bid invites, reminders before bids are due, awarded or not, insurance about to expire, invoice approved,
            sent back and paid
          </label>
          <p className={`small ${mail.ready ? "success" : "notice"}`} style={{ margin: 0 }}>
            {mail.ready ? "Email is working on this copy of the app." : `Emails are not going out yet. ${mail.why} Until then they're listed below as "Not sent" so you can see what subs would get.`}
          </p>
          <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}>
            <input type="checkbox" name="require_signed_contract" defaultChecked={c.require_signed_contract !== false} />
            Subs sign their contract in the portal before they can send invoices (contracts from before this are left alone)
          </label>
          <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}>
            <input type="checkbox" name="require_pay_waivers" defaultChecked={c.require_pay_waivers !== false} />
            Don&apos;t let a bill be marked paid without a lien waiver for it and an unconditional waiver for the sub&apos;s last payment
          </label>
          <label>
            Subcontract terms (printed on every new contract; each contract keeps the terms it was signed with)
            <textarea name="subcontract_terms" defaultValue={c.subcontract_terms ?? ""} style={{ minHeight: "12rem" }} />
          </label>
          <p className="small muted" style={{ margin: 0 }}>These terms are a plain starting point, not legal advice. Have your attorney look them over once.</p>
          {!ro && <div><button className="btn primary">Save</button></div>}
        </fieldset>
      </form>

      <section className="card" id="emails">
        <h2 style={{ marginTop: 0 }}>Emails to subs</h2>
        {(mails ?? []).length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>None yet. They show up here as bids go out, invoices move, and paperwork comes due.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Status</th></tr></thead>
              <tbody>
                {(mails ?? []).map((m) => (
                  <tr key={m.id as string}>
                    <td className="nowrap small">{date(m.created_at as string)}</td>
                    <td className="small">{m.sub_id ? subName.get(m.sub_id as string) : ""}<div className="muted">{m.to_email as string}</div></td>
                    <td className="small">
                      <details>
                        <summary>{m.subject as string}</summary>
                        <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: "4px 0 0" }}>{m.body as string}</pre>
                      </details>
                    </td>
                    <td className="small">
                      <span className={`badge ${m.status === "sent" ? "signed" : m.status === "failed" ? "declined" : "draft"}`}>{MAIL_STATUS[m.status as string]}</span>
                      {m.detail ? <div className="muted">{m.detail as string}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" id="team">
        <h2>Team</h2>
        <p className="small muted">
          Owners can do everything. Crew can do everything except change these settings. Subs are added on the Subs
          page, not here.
        </p>
        {isOwner && process.env.PM_LOCAL === "1" ? (
          <details style={{ marginBottom: "0.75rem" }}>
            <summary className="btn small">Add person</summary>
            <form action={addPerson} className="stack" style={{ marginTop: "0.75rem", maxWidth: "28rem" }}>
              <label>
                Name
                <input name="full_name" />
              </label>
              <label>
                Email
                <input name="email" type="email" required />
              </label>
              <label>
                Role
                <select name="role" defaultValue="crew">
                  <option value="crew">Crew (everything except Settings)</option>
                  <option value="owner">Owner (everything)</option>
                </select>
              </label>
              <div>
                <button className="btn primary">{isOnlineApp ? "Add and make a sign-in link" : "Add"}</button>
              </div>
            </form>
          </details>
        ) : null}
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
                      ) : null}
                      {p.id !== me.id && isOnlineApp && (p.role === "owner" || p.role === "crew") ? (
                        <form action={makePersonLink} style={{ marginTop: "0.25rem" }}>
                          <input type="hidden" name="email" value={p.email ?? ""} />
                          <button className="btn small">Make a sign-in link</button>
                        </form>
                      ) : null}
                      {p.id === me.id ? <span className="small muted">You</span> : null}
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
