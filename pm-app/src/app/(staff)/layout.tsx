import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/format";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireStaff();
  return (
    <>
      <header className="topbar no-print">
        <Link href="/today" className="brand">
          Job Manager
        </Link>
        <nav>
          <Link href="/today">Today</Link>
          <Link href="/projects">Projects</Link>
          <Link href="/schedule">Schedule</Link>
          <Link href="/clients">Clients</Link>
          <Link href="/subs">Subs</Link>
          <Link href="/equipment">Equipment</Link>
          <Link href="/catalog">Price list</Link>
          <Link href="/bid-helper">Bid helper</Link>
          <Link href="/import">Import</Link>
          <Link href="/settings">Settings</Link>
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
