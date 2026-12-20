import { notFound } from "next/navigation";
import { isLocalMode } from "@/lib/supabase/server";
import { TEST_LABEL } from "@/lib/local/view-as";
import { realOwner, registeredTestLogins, testLoginCandidates } from "@/lib/test-logins";
import { openAs, useAsTestLogin } from "./actions";

export const metadata = { title: "Open Job Manager as" };

// After the owner signs in (and from "Test logins" in the menu): open Job Manager as
// yourself, or look through your Test Sub or Test Owner account without signing out.
export default async function ChoosePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (!isLocalMode()) notFound();
  const owner = await realOwner();
  if (!owner) notFound();
  const { error } = await searchParams;
  const [registered, candidates] = await Promise.all([registeredTestLogins(), testLoginCandidates(owner)]);
  const has = (k: "sub" | "client") => registered.find((r) => r.kind === k);
  const choices = [
    { to: "jm", title: "Job Manager", note: "Your normal view" },
    { to: "sub", title: TEST_LABEL.sub, note: has("sub") ? `The sub portal, as ${has("sub")!.name}` : null },
    { to: "client", title: TEST_LABEL.client, note: has("client") ? `The owner portal, as ${has("client")!.name}` : null },
  ];
  const unregistered = candidates.filter((c) => has(c.kind)?.email.toLowerCase() !== c.email.toLowerCase());

  return (
    <main className="choose">
      <h1>Open Job Manager as</h1>
      {error ? <p className="error">{error}</p> : null}
      <div className="choose-grid">
        {choices.map((c) =>
          c.note ? (
            <form key={c.to} action={openAs}>
              <input type="hidden" name="to" value={c.to} />
              <button type="submit" className="choose-card">
                <strong>{c.title}</strong>
                <span className="muted small">{c.note}</span>
              </button>
            </form>
          ) : (
            <div key={c.to} className="choose-card off">
              <strong>{c.title}</strong>
              <span className="muted small">Not set up yet (below)</span>
            </div>
          ),
        )}
      </div>
      <p className="muted small">
        A test view shows exactly what that sub or owner sees. A bar at the top takes you back. Test visits don&apos;t show in
        Sign-in activity and never send you a visit email. Emails the app sends a test account go to your own + address.
      </p>
      {unregistered.length ? (
        <section className="card">
          <h2>Set up test logins</h2>
          <p className="muted small">These use one of your own + email addresses. Pick the one to use for each.</p>
          {unregistered.map((c) => (
            <form key={`${c.kind}-${c.id}`} action={useAsTestLogin} className="choose-row">
              <input type="hidden" name="kind" value={c.kind} />
              <input type="hidden" name="id" value={c.id} />
              <span>
                {c.name} <span className="muted small">({c.kind === "sub" ? "sub" : "client"}, {c.email})</span>
              </span>
              <button type="submit" className="btn small">
                Use as {TEST_LABEL[c.kind]}
              </button>
            </form>
          ))}
        </section>
      ) : !has("sub") || !has("client") ? (
        <p className="muted small">
          To add a test login, make a sub or client whose email is your own address with a + tag (for example
          you+testsub@yourdomain.com), then come back here.
        </p>
      ) : null}
    </main>
  );
}
