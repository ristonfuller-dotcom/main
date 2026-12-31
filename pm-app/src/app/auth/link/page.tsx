import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { safePath } from "@/lib/form";
import { isOnline, passwordProblem, peekLink, redeemLoginLink, setPassword } from "@/lib/local/online";
import { LINK_COOKIE } from "@/lib/supabase/middleware";

export const metadata = { title: "Sign in" };

// The link opens this page and the button signs in. Email scanners that open
// links on their own don't press buttons, so they can't use the link up.
// Someone without a password yet (or using a "set your password" link) picks
// one here first. The middleware moves the link's code from the address into a cookie.
async function signIn(fd: FormData) {
  "use server";
  const t = String(fd.get("t") ?? "");
  const info = await peekLink(t);
  if (!info) redirect("/auth/link?bad=1");
  let newPassword: string | null = null;
  if (info.needsPassword) {
    const pw = String(fd.get("password") ?? "");
    const problem = passwordProblem(pw, String(fd.get("again") ?? ""));
    if (problem) redirect(`/auth/link?error=${encodeURIComponent(problem)}`);
    newPassword = pw;
  }
  const got = await redeemLoginLink(t);
  if (!got) redirect("/auth/link?bad=1");
  (await cookies()).delete({ name: LINK_COOKIE, path: "/auth/link" });
  if (newPassword) await setPassword(got.email, newPassword);
  const { localSignIn } = await import("@/lib/local/client");
  await localSignIn(got.email, "link");
  redirect(safePath(got.next));
}

export default async function LinkPage({
  searchParams,
}: {
  searchParams: Promise<{ bad?: string; error?: string }>;
}) {
  const { bad, error } = await searchParams;
  const t = (await cookies()).get(LINK_COOKIE)?.value;
  const info = !bad && isOnline() && t ? await peekLink(t) : null;
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>{info?.needsPassword ? "Pick your password" : "Sign in"}</h1>
        {info ? (
          <form action={signIn} className="stack">
            <input type="hidden" name="t" value={t} />
            {info.needsPassword ? (
              <>
                <p className="muted" style={{ margin: 0 }}>
                  For <strong>{info.email}</strong>. From now on you sign in with this email and password.
                </p>
                {/* Lets the browser save the email with the password. */}
                <input type="email" name="username" value={info.email} autoComplete="username" readOnly hidden />
                <label>
                  New password (at least 8 characters)
                  <input type="password" name="password" required minLength={8} autoComplete="new-password" />
                </label>
                <label>
                  Type it again
                  <input type="password" name="again" required minLength={8} autoComplete="new-password" />
                </label>
                <button className="btn primary">Save password and sign in</button>
              </>
            ) : (
              <button className="btn primary">Sign in to Job Manager</button>
            )}
            {error ? <p className="error">{error}</p> : null}
          </form>
        ) : (
          <>
            <p className="error">This link has been used or has expired.</p>
            <Link className="btn primary" href="/login">Go to sign in</Link>
            <Link className="small" href="/login?forgot=1">Email me a new link to set my password</Link>
          </>
        )}
      </div>
    </main>
  );
}
