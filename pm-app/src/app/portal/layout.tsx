import Link from "next/link";
import { requireClient } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireClient();
  const supabase = await createClient();
  const { data: company } = await supabase.from("company_settings").select("name").single();
  return (
    <>
      <header className="topbar no-print">
        <Link href="/portal" className="brand">
          {company?.name ?? "Your projects"}
        </Link>
        <nav>
          <Link href="/portal">My projects</Link>
        </nav>
        <form action="/auth/signout" method="post" className="who">
          <span className="hide-sm">{profile.email}</span>
          <button type="submit">Sign out</button>
        </form>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
