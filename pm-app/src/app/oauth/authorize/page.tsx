// The screen where a signed-in owner or crew member lets Claude read Job
// Manager, and, when it asks, add to and update the shared list.
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth";
import { canWriteList, checkAuthorize } from "@/lib/mcp/oauth";
import { connectorAvailable } from "@/lib/mcp/http";
import { allowAccess, denyAccess } from "./actions";

export const metadata = { title: "Connect Claude" };
export const dynamic = "force-dynamic";

const FIELDS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"] as const;

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const q: Record<string, string | undefined> = {};
  for (const k of FIELDS) {
    const v = raw[k];
    q[k] = Array.isArray(v) ? v[0] : v;
  }
  if (!connectorAvailable()) return <Message title="Not available">Connecting apps only works on the online version of Job Manager.</Message>;

  const req = await checkAuthorize(q);
  if ("error" in req) return <Message title="Can't connect">{req.error}</Message>;

  const profile = await getProfile();
  if (!profile) {
    const back = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => e[1] != null));
    redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${back}`)}`);
  }
  if (profile.role !== "owner" && profile.role !== "crew") {
    return <Message title="Not allowed">Only the owner and crew can connect apps to Job Manager.</Message>;
  }

  const appName = req.client.client_name?.slice(0, 60) || "An app";
  const writes = canWriteList(req.scope);
  const host = new URL(req.redirectUri).host;
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>Connect {appName}?</h1>
        <p>
          <strong>{appName}</strong> wants to {writes ? "use" : "read"} Job Manager as <strong>{profile.full_name || profile.email}</strong>.
        </p>
        <ul className="small">
          <li>It can read your list, what needs attention, jobs, schedules and daily logs.</li>
          {writes ? (
            <>
              <li>It can add items to the shared list (everyone on staff sees them), mark them done or not done, and move their day, due date or job.</li>
              <li>It can&apos;t delete anything, or change schedules, money, bills or subs, or pay or send anything.</li>
            </>
          ) : (
            <li>It can&apos;t change, delete, pay or send anything.</li>
          )}
          <li>You can cut it off any time in Settings, under Connected apps.</li>
        </ul>
        <p className="muted small">After you choose, you go back to {host}.</p>
        <div className="row">
          <form action={allowAccess}>
            {FIELDS.map((k) => (q[k] != null ? <input key={k} type="hidden" name={k} value={q[k]} /> : null))}
            <button type="submit" className="btn primary">Allow</button>
          </form>
          <form action={denyAccess}>
            {FIELDS.map((k) => (q[k] != null ? <input key={k} type="hidden" name={k} value={q[k]} /> : null))}
            <button type="submit" className="btn">Cancel</button>
          </form>
        </div>
      </div>
    </main>
  );
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>{title}</h1>
        <p>{children}</p>
        <a className="btn" href="/today">Go to Job Manager</a>
      </div>
    </main>
  );
}
