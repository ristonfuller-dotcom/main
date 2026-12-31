import { isLocalMode } from "@/lib/supabase/server";
import { ROLE_LABEL } from "@/lib/format";
import { sendLoginLink, sendPasswordLink, signInWithPassword } from "./actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; error?: string; next?: string; restored?: string; forgot?: string; email?: string; pwset?: string; signedout?: string }>;
}) {
  const { sent, error, next, restored, forgot, email, pwset, signedout } = await searchParams;
  const local = isLocalMode() && process.env.PM_ONLINE !== "1";
  const online = isLocalMode() && process.env.PM_ONLINE === "1";
  if (online) {
    return (
      <main className="auth-page">
        <div className="card auth-card">
          <h1>{forgot ? "Set or reset your password" : "Sign in"}</h1>
          {restored ? <p className="success">Backup restored. Sign in again.</p> : null}
          {pwset ? <p className="success">Password saved. Use it next time you sign in.</p> : null}
          {signedout ? <p className="success">You&apos;re signed out on every phone and computer. Sign in again here.</p> : null}
          {sent ? (
            <>
              <p className="notice">
                Check your email. We sent a link to <strong>{sent}</strong> to set your password. It works once and
                expires in 1 hour.
              </p>
              <a className="btn" href="/login">Back to sign in</a>
            </>
          ) : forgot ? (
            <>
              <p className="muted">
                First time here, or forgot your password? Enter your email and we&apos;ll send you a link to pick a new
                password.
              </p>
              <form action={sendPasswordLink} className="stack">
                <input type="hidden" name="next" value={next ?? ""} />
                <label>
                  Email
                  <input type="email" name="email" required autoComplete="email" inputMode="email" defaultValue={email ?? ""} />
                </label>
                <button type="submit" className="btn primary">Email me a link</button>
              </form>
              <a className="small" href={"/login" + (email ? `?email=${encodeURIComponent(email)}` : "")}>Back to sign in</a>
            </>
          ) : (
            <>
              <form action={signInWithPassword} className="stack">
                <input type="hidden" name="next" value={next ?? ""} />
                <label>
                  Email
                  <input type="email" name="email" required autoComplete="username" inputMode="email" defaultValue={email ?? ""} />
                </label>
                <label>
                  Password
                  <input type="password" name="password" required autoComplete="current-password" />
                </label>
                <button type="submit" className="btn primary">Sign in</button>
              </form>
              <a className="small" href={"/login?forgot=1" + (email ? `&email=${encodeURIComponent(email)}` : "") + (next ? `&next=${encodeURIComponent(next)}` : "")}>
                First time here or forgot your password?
              </a>
            </>
          )}
          {error ? <p className="error">{error}</p> : null}
        </div>
      </main>
    );
  }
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
