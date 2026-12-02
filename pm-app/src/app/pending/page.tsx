import { redirect } from "next/navigation";
import { getProfile, homeFor } from "@/lib/auth";

export const metadata = { title: "Waiting for access" };

export default async function PendingPage() {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "pending" && profile.role !== "sub") redirect(homeFor(profile));
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1>You are signed in</h1>
        <p>
          {profile.role === "sub"
            ? "Your login is not linked to a subcontractor yet. Ask the company to add your email to their sub list, then sign in again."
            : "Your account is waiting for access. Ask the company to add you, then sign in again."}
        </p>
        <p className="muted">Signed in as {profile.email}</p>
        <form action="/auth/signout" method="post">
          <button className="btn">Sign out</button>
        </form>
      </div>
    </main>
  );
}
