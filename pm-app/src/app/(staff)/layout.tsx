import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireStaff();
  const supabase = await createClient();
  const [clients, { count }] = await Promise.all([
    clientFeaturesOn(),
    supabase.from("sub_invoices").select("id", { count: "exact", head: true }).eq("status", "submitted"),
  ]);
  const waiting = count ?? 0;
  return (
    <>
      <header className="topbar no-print">
        <Link href="/today" className="brand">
          Job Manager
        </Link>
        <nav>
          <Link href="/today">Today</Link>
          <Link href="/projects">Jobs</Link>
          <Link href="/schedule">Schedule</Link>
          <Link href="/bills">Bills{waiting ? <span className="nav-count">{waiting}</span> : null}</Link>
          <Link href="/subs">Subs</Link>
          <Link href="/equipment">Equipment</Link>
          <details className="nav-more">
            <summary>More</summary>
            <div className="nav-menu">
              {clients && <Link href="/clients">Clients</Link>}
              {clients && <Link href="/catalog">Price list</Link>}
              <Link href="/bid-helper">Bid helper ($/sf)</Link>
              <Link href="/subs/paperwork">Sub paperwork report</Link>
              <Link href="/import">Import from Yardi</Link>
              <Link href="/settings">Settings</Link>
            </div>
          </details>
        </nav>
        <form action="/auth/signout" method="post" className="who">
          <span className="hide-sm">
            {profile.full_name || profile.email} · {ROLE_LABEL[profile.role]}
          </span>
          <button type="submit">Sign out</button>
        </form>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
