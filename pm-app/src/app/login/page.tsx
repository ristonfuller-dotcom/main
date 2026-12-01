import { sendLoginLink } from "./actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; error?: string; next?: string }>;
}) {
  const { sent, error, next } = await searchParams;
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>Sign in</h1>
        {sent ? (
          <p className="notice">
            Check your email. We sent a sign-in link to <strong>{sent}</strong>. Open it on this device or any other.
          </p>
        ) : (
          <>
            <p className="muted">Enter your email and we will send you a link to sign in. No password needed.</p>
            <form action={sendLoginLink} className="stack">
              <input type="hidden" name="next" value={next ?? ""} />
              <label>
                Email
                <input type="email" name="email" required autoComplete="email" inputMode="email" />
              </label>
              <button type="submit" className="btn primary">
                Email me a link
              </button>
            </form>
          </>
        )}
        {error ? <p className="error">{error}</p> : null}
      </div>
    </main>
  );
}
