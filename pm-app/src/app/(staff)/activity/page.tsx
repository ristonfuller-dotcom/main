import { requireOwner } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { date } from "@/lib/format";
import { ROLE_WORD, duration, isOnNow, loadSignIns, loadVisits, pageName, visitLength, type Visit } from "@/lib/activity";
import { setSubVisitEmail } from "./actions";
import { DesktopAlerts } from "./DesktopAlerts";

export const metadata = { title: "Sign-in activity" };
export const dynamic = "force-dynamic";

const HOW: Record<string, string> = { password: "Password", link: "Email link", pc: "PC copy" };
const ROLES = ["all", "sub", "client", "crew", "owner"] as const;
const FILTER_WORD: Record<string, string> = { all: "Everyone", sub: "Subs", client: "Clients", crew: "Crew", owner: "Owner" };

function PageList({ v }: { v: Visit }) {
  if (!v.pages.length) return null;
  const pages = [...v.pages].sort((a, b) => b.active_seconds - a.active_seconds);
  return (
    <details>
      <summary className="small">{v.pages.length} page{v.pages.length === 1 ? "" : "s"} looked at</summary>
      <table className="small">
        <thead>
          <tr>
            <th>Page</th>
            <th className="right">Time on screen</th>
          </tr>
        </thead>
        <tbody>
          {pages.map((p) => (
            <tr key={p.path}>
              <td>{pageName(p)}</td>
              <td className="right">{p.active_seconds ? duration(p.active_seconds) : "under a minute"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ role?: string; days?: string; saved?: string; error?: string }> }) {
  const me = await requireOwner();
  const { role: roleParam, days: daysParam, saved, error } = await searchParams;
  const role = (ROLES as readonly string[]).includes(roleParam ?? "") ? (roleParam as string) : "all";
  const days = [7, 30, 90].includes(Number(daysParam)) ? Number(daysParam) : 30;
  const supabase = await createClient();
  const [visits, signIns, { data: settings }] = await Promise.all([
    loadVisits(supabase, { days }),
    loadSignIns(supabase, days),
    supabase.from("company_settings").select("email_on_sub_visit").maybeSingle(),
  ]);
  const emailOn = !!settings?.email_on_sub_visit;
  const now = new Date();
  // You, on this page, aren't news: "On now" is everyone else.
  const onNow = visits.filter((v) => v.user_id !== me.id && isOnNow(v.last_seen_at, now));
  const shown = visits.filter((v) => role === "all" || v.role === role);
  const shownSignIns = signIns.filter((s) => role === "all" || s.role === role);
  const link = (q: Record<string, string | number>) => "?" + new URLSearchParams({ role, days: String(days), ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])) }).toString();

  return (
    <div className="stack">
      <h1>Sign-in activity</h1>
      <p className="muted small" style={{ marginTop: 0 }}>
        Who&apos;s on now, who has signed in, how long they stayed and what they looked at. Time counts only while a page is
        on their screen. A visit ends after 15 minutes away. Kept 90 days. Only you can see this page.
      </p>
      {saved ? <p className="success">Emails when a sub signs in are now {saved}.</p> : null}
      {error ? <p className="error">{error}</p> : null}

      <section className="card stack">
        <h2 style={{ margin: 0 }}>On now ({onNow.length})</h2>
        {onNow.length ? (
          <ul className="stack" style={{ margin: 0, paddingLeft: "1.2em" }}>
            {onNow.map((v) => (
              <li key={v.id}>
                <strong>{v.name}</strong> <span className="muted small">{ROLE_WORD[v.role] ?? v.role}</span> · on for {duration(visitLength(v))}
                {v.current_page ? <> · looking at <em>{pageName({ title: v.current_page, path: "" })}</em></> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted" style={{ margin: 0 }}>Nobody else is on right now.</p>
        )}
      </section>

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Tell me when a sub signs in</h2>
        <DesktopAlerts />
        <form action={setSubVisitEmail} className="row" style={{ gap: ".5rem", alignItems: "center" }}>
          <input type="hidden" name="on" value={emailOn ? "0" : "1"} />
          <span className="small">
            Email: <strong>{emailOn ? "on" : "off"}</strong>. One email each time a sub starts a visit.
          </span>
          <button type="submit" className="btn small">{emailOn ? "Turn email off" : "Turn email on"}</button>
        </form>
      </section>

      <nav className="row small" style={{ gap: ".75rem", flexWrap: "wrap" }}>
        <span>Show:</span>
        {ROLES.map((r) => (
          <a key={r} href={link({ role: r })} aria-current={r === role ? "page" : undefined}>
            {FILTER_WORD[r]}
          </a>
        ))}
        <span>·</span>
        {[7, 30, 90].map((d) => (
          <a key={d} href={link({ days: d })} aria-current={d === days ? "page" : undefined}>
            {d} days
          </a>
        ))}
      </nav>

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Visits ({shown.length})</h2>
        {shown.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Who</th>
                  <th>Started</th>
                  <th className="right">Length</th>
                  <th className="right">On screen</th>
                  <th>What they looked at</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <strong>{v.name}</strong>
                      <div className="small muted">
                        {ROLE_WORD[v.role] ?? v.role}
                        {v.email && v.email !== v.name ? ` · ${v.email}` : ""}
                        {isOnNow(v.last_seen_at, now) ? " · on now" : ""}
                      </div>
                    </td>
                    <td>{date(v.started_at)}</td>
                    <td className="right">{duration(visitLength(v))}</td>
                    <td className="right">{duration(v.active_seconds)}</td>
                    <td>
                      <PageList v={v} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>No visits in the last {days} days.</p>
        )}
      </section>

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Sign-ins ({shownSignIns.length})</h2>
        {shownSignIns.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Who</th>
                  <th>When</th>
                  <th>How</th>
                </tr>
              </thead>
              <tbody>
                {shownSignIns.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <strong>{s.name}</strong> <span className="small muted">{ROLE_WORD[s.role] ?? s.role}</span>
                    </td>
                    <td>{date(s.at)}</td>
                    <td>{HOW[s.how] ?? s.how}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>No sign-ins in the last {days} days. People stay signed in for 30 days, so most use shows under Visits.</p>
        )}
      </section>
    </div>
  );
}
