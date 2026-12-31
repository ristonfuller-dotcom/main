import Link from "next/link";
import { QuickBooksSection } from "./QuickBooksSection";
import { UseMySpot } from "./UseMySpot";
import { ConnectedApps } from "./ConnectedApps";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/format";
import type { CompanySettings, Profile } from "@/lib/types";
import { cancelInvite, changeMyPassword, saveCompany, saveMyName, saveSubRules, setRole, signOutAllDevices, saveJarvis } from "./actions";
import { cookies } from "next/headers";
import { LOOK_COOKIE, LOOKS, lookFor } from "@/lib/look";
import { PasswordLinkButton } from "./PasswordLinkButton";
import { InviteForm } from "./InviteForm";
import { GreetingSetting } from "./GreetingSetting";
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
  const [{ data: company }, { data: mails }, { data: subNames }, { data: people }, { data: invites }] = await Promise.all([
    supabase.from("company_settings").select("*").single(),
    supabase.from("email_log").select("id, created_at, kind, to_email, subject, body, status, detail, sub_id").order("created_at", { ascending: false }).limit(60),
    supabase.from("subs").select("id, name"),
    supabase.from("profiles").select("id, email, full_name, role, client_id").order("created_at"),
    isOwner
      ? supabase.from("staff_invites").select("email, role, invited_at").is("accepted_at", null).order("invited_at")
      : Promise.resolve({ data: [] as { email: string; role: string; invited_at: string }[] }),
  ]);
  const c = company as CompanySettings;
  // Subs and clients sign in through their own record; they never get a staff role here.
  const team = ((people ?? []) as Profile[]).filter((p) => p.role !== "client" && p.role !== "sub");
  const subLogins = ((people ?? []) as Profile[]).filter((p) => p.role === "sub").length;
  const ro = !isOwner;
  const mail = emailReady();
  const subName = new Map((subNames ?? []).map((x) => [x.id as string, x.name as string]));
  const online = process.env.PM_LOCAL === "1" && process.env.PM_ONLINE === "1";
  const hasPw = online ? await (await import("@/lib/local/online")).hasPassword(me.email) : false;
  const greet = isOwner ? await (await import("@/lib/files")).greetingFiles(supabase) : null;
  const look = lookFor((await cookies()).get(LOOK_COOKIE)?.value);
  const MAIL_STATUS: Record<string, string> = { sent: "Sent", not_sent: "Not sent", failed: "Failed" };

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


      {/* A plain form (no script) so the whole page reloads in the new look. */}
      <form action="/look" method="post" className="card stack" id="look">
        <div>
          <h2 style={{ margin: 0 }}>Look</h2>
          <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
            Changes only colors and lettering, on this computer or phone. Nothing else changes. Now: <strong>{look.name}</strong>
          </p>
        </div>
        <div className="look-pick">
          {LOOKS.map((l) => (
            <button key={l.id || "current"} name="look" value={l.id} className={`look-opt${l.id === look.id ? " on" : ""}`} aria-pressed={l.id === look.id}>
              <span className={`look-swatch look-sw-${l.id || "current"}`} aria-hidden="true" />
              <strong>{l.name}</strong>
              <span className="small muted">{l.about}</span>
            </button>
          ))}
        </div>
      </form>

      {isOwner ? <GreetingSetting fullName={me.full_name ?? null} music={greet?.greeting_audio ?? null} night={greet?.greeting_night ?? null} /> : null}

      {isOwner ? (
        <form action={saveJarvis} className="card stack" id="jarvis">
          <h2 style={{ margin: 0 }}>Jarvis</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Brain (Anthropic): {process.env.ANTHROPIC_API_KEY ? "on" : "off, add ANTHROPIC_API_KEY in Railway"}. Voice (ElevenLabs):{" "}
            {process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID ? "on" : "off (the briefing shows as text) until ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are added in Railway"}.
          </p>
          <label className="check">
            <input type="checkbox" name="briefing_on" defaultChecked={c.briefing_on !== false} /> Morning briefing on workdays (Mon-Fri), first time you open Job Manager between 5 AM and noon. Plays once a day across all your devices.
          </label>
          <div className="form-grid">
            <label>
              Weather for
              <input name="weather_place" defaultValue={c.weather_place ?? "Wasilla"} maxLength={60} />
            </label>
            <label>
              Latitude
              <input name="weather_lat" inputMode="decimal" defaultValue={String(c.weather_lat ?? 61.5814)} />
            </label>
            <label>
              Longitude
              <input name="weather_lon" inputMode="decimal" defaultValue={String(c.weather_lon ?? -149.4394)} />
            </label>
          </div>
          <UseMySpot />
          <p className="small muted" style={{ margin: 0 }}>
            Set this to the job site: wind in particular changes a lot over a few miles. Weather comes free from the National Weather Service, which is sent these coordinates. Wasilla is 61.5814, -149.4394; Anchorage is 61.2181, -149.9003; Palmer is 61.5997, -149.1128.
          </p>
          <div>
            <button className="btn primary">Save Jarvis settings</button>
          </div>
        </form>
      ) : null}

      {online ? (
        <form action={changeMyPassword} className="card stack" id="password">
          <h2 style={{ margin: 0 }}>{hasPw ? "Change my password" : "Pick a password"}</h2>
          <input type="email" name="username" value={me.email} autoComplete="username" readOnly hidden />
          <div className="form-grid">
            {hasPw ? (
              <label>
                Current password
                <input type="password" name="current" required autoComplete="current-password" />
              </label>
            ) : null}
            <label>
              New password (at least 8 characters)
              <input type="password" name="password" required minLength={8} autoComplete="new-password" />
            </label>
            <label>
              Type it again
              <input type="password" name="again" required minLength={8} autoComplete="new-password" />
            </label>
          </div>
          <div>
            <button className="btn">Save password</button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>A new password signs you out on your other phones and computers.</p>
        </form>
      ) : null}

      {online ? (
        <form action={signOutAllDevices} className="card row" id="devices" style={{ alignItems: "center" }}>
          <div style={{ flex: "1 1 260px" }}>
            <h2 style={{ margin: 0 }}>Lost a phone?</h2>
            <p className="small muted" style={{ margin: "0.25rem 0 0" }}>
              This signs you out on every phone and computer, this one too. Then sign in again here. Only your own sign-ins end.
            </p>
          </div>
          <button className="btn">Sign out on all devices</button>
        </form>
      ) : null}

      <form action={saveCompany} className="card stack">
        <h2>Company (shows on proposals)</h2>
        {ro ? <p className="small muted">Only the owner can change these.</p> : null}
        <fieldset disabled={ro} style={{ border: "none", padding: 0, margin: 0 }}>
          <div className="form-grid">
            <label>
              Company name
              <input name="name" defaultValue={c.name === "Your Company" ? "" : c.name} placeholder="MARS Investments LLC" />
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
              Alaska contractor registration number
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
              Show client features and the owner portal: clients (building owners), owner contracts, change orders, client invoices,
              estimates, price list and selections. Off keeps the app to your own jobs. Nothing is deleted when it&apos;s off.
            </label>
            {c.client_features ? (
              <label className="wide" id="owner-contract">
                Owner contract: standard terms and conditions (each new owner contract starts with these; plain draft, have your attorney review)
                <textarea name="owner_contract_terms" rows={8} defaultValue={c.owner_contract_terms ?? ""} />
              </label>
            ) : null}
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
            Email subs when something happens: bid invites, awarded or not, contracts, invoice approved, sent back and paid
          </label>
          <label className="row" style={{ flexDirection: "row", fontWeight: 400 }}>
            <input type="checkbox" name="reminder_emails" defaultChecked={c.reminder_emails === true} />
            Send reminder emails. To subs: bids due, insurance about to expire, waivers to sign after a payment clears. To you and your team:
            Waiting on items due tomorrow, and each late one every morning.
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
          <h3 style={{ margin: "0.5rem 0 0" }} id="waiver-wording">Lien waivers</h3>
          <div className="form-grid">
            <label>
              Ask for a waiver from any supplier the sub owes this much or more
              <input name="supplier_waiver_min" inputMode="decimal" defaultValue={Number(c.supplier_waiver_min ?? 5000)} />
            </label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            The app picks the right one of four waivers and fills it in. The sub signs a conditional one with each invoice (it counts only once
            they have the money) and an unconditional one after the payment clears. The last payment on a contract, or the retainage, uses the
            final pair. A signed waiver keeps the wording it was signed with.
          </p>
          <details>
            <summary>Change the wording</summary>
            <div className="stack" style={{ marginTop: 8 }}>
              <p className="small muted" style={{ margin: 0 }}>
                The top of each waiver (sub, payer, owner, lender, job, property, contract, invoice, amount, dates) is filled in for you. Blanks you can use:{" "}
                {"{payment} {through} {paid_by} {paid_date} {payer} {owner} {job} {claimant} {retainage} {unpaid_invoices} {open_items} {owed_list} {supplier_min} {final_contract} {paid_to_date} {total_paid} {left_over}"}.
              </p>
              {([
                ["waiver_conditional_text", "Conditional, progress payment (signed with each invoice)"],
                ["waiver_unconditional_text", "Unconditional, progress payment (signed after each payment clears)"],
                ["waiver_final_conditional_text", "Conditional, final payment (signed before the last payment or retainage)"],
                ["waiver_final_unconditional_text", "Unconditional, final payment (signed after it clears)"],
              ] as const).map(([k, label]) => (
                <label key={k}>
                  {label}
                  <textarea name={k} defaultValue={c[k] ?? ""} style={{ minHeight: "14rem" }} />
                </label>
              ))}
            </div>
          </details>
          <p className="small muted" style={{ margin: 0 }}>This wording is a draft, not legal advice. Have your attorney approve it, along with the subcontract terms.</p>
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
          Invite a partner or crew member below. Their invite email has a link to pick a password, then they&apos;re
          in. If someone forgets their password, press Reset password next to their name. Crew can do everything
          except change these settings. Anyone who signs in without an invite waits here as &quot;No access&quot; until you
          give them a role.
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
                        <div className="stack" style={{ gap: 6 }}>
                        <form action={setRole} className="row">
                          <input type="hidden" name="id" value={p.id} />
                          <select name="role" defaultValue={p.role}>
                            <option value="owner">Owner</option>
                            <option value="crew">Crew</option>
                            <option value="pending">No access</option>
                          </select>
                          <button className="btn small">Set</button>
                        </form>
                        {online ? <PasswordLinkButton id={p.id} /> : null}
                        </div>
                      ) : (
                        <span className="small muted">You</span>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
              {(invites ?? []).map((i) => (
                <tr key={`invite-${i.email}`}>
                  <td>
                    {i.email as string}
                    <div className="small muted">Invited {date(i.invited_at as string)}, hasn&apos;t signed in yet</div>
                  </td>
                  <td>{ROLE_LABEL[i.role as Profile["role"]]} (invited)</td>
                  <td>
                    <form action={cancelInvite}>
                      <input type="hidden" name="email" value={i.email as string} />
                      <button className="btn small">Cancel invite</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {subLogins > 0 ? (
          <p className="small muted">
            {subLogins} sub {subLogins === 1 ? "login isn't" : "logins aren't"} listed here. Subs sign in with the email on
            their record on the <Link href="/subs">Subs</Link> page.
          </p>
        ) : null}
        {isOwner ? <InviteForm /> : null}
      </section>
      <QuickBooksSection isOwner={isOwner} params={sp} />
      <ConnectedApps me={me} />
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
