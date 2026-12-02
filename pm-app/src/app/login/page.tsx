import { isLocalMode } from "@/lib/supabase/server";
import { ROLE_LABEL } from "@/lib/format";
import { sendLoginLink } from "./actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; error?: string; next?: string; restored?: string }>;
}) {
  const { sent, error, next, restored } = await searchParams;
  const local = isLocalMode() && process.env.PM_ONLINE !== "1";
  const people = local ? await (await import("@/lib/local/client")).localPeople() : [];

  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>Sign in</h1>
        {restored ? <p className="success">Backup restored. Sign in again.</p> : null}
        {local ? (
          <p className="notice small">
            <strong>Local mode.</strong> Everything stays on this computer and no emails are sent. Type any email to
            sign in as that person. The first email you use becomes the owner.
          </p>
        ) : null}
        {sent ? (
          <p className="notice">
            Check your email. We sent a sign-in link to <strong>{sent}</strong>. Open it on this device or any other.
          </p>
        ) : (
          <>
            {!local ? (
              <p className="muted">Enter your email and we will send you a link to sign in. No password needed.</p>
            ) : null}
            <form action={sendLoginLink} className="stack">
              <input type="hidden" name="next" value={next ?? ""} />
              <label>
                Email
                <input type="email" name="email" required autoComplete="email" inputMode="email" />
              </label>
              <button type="submit" className="btn primary">
                {local ? "Sign in" : "Email me a link"}
              </button>
            </form>
          </>
        )}
        {local && people.length ? (
          <div className="stack" style={{ marginTop: "1rem" }}>
            <div className="small muted">Or sign in again as</div>
            {people.map((p) => (
              <form key={p.email} action={sendLoginLink}>
                <input type="hidden" name="email" value={p.email} />
                <input type="hidden" name="next" value="" />
                <button className="btn" style={{ width: "100%", justifyContent: "space-between" }}>
                  <span>{p.email}</span>
                  <span className="small muted">{ROLE_LABEL[p.role] ?? p.role}</span>
                </button>
              </form>
            ))}
          </div>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
      </div>
    </main>
  );
}
