import Link from "next/link";
import { redirect } from "next/navigation";
import { isOnline, linkIsGood, redeemLoginLink } from "@/lib/local/online";

export const metadata = { title: "Sign in" };

// The link opens this page and the button signs in. Email scanners that open
// links on their own don't press buttons, so they can't use the link up.
async function signIn(fd: FormData) {
  "use server";
  const got = await redeemLoginLink(String(fd.get("t") ?? ""));
  if (!got) redirect("/auth/link?bad=1");
  const { localSignIn } = await import("@/lib/local/client");
  await localSignIn(got.email);
  redirect(got.next.startsWith("/") && !got.next.startsWith("//") ? got.next : "/");
}

export default async function LinkPage({ searchParams }: { searchParams: Promise<{ t?: string; bad?: string }> }) {
  const { t, bad } = await searchParams;
  const good = !bad && isOnline() && !!t && (await linkIsGood(t));
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>Sign in</h1>
        {good ? (
          <form action={signIn} className="stack">
            <input type="hidden" name="t" value={t} />
            <button className="btn primary">Sign in to Job Manager</button>
          </form>
        ) : (
          <>
            <p className="error">This sign-in link has been used or has expired.</p>
            <Link className="btn primary" href="/login">Get a new link</Link>
          </>
        )}
      </div>
    </main>
  );
}
