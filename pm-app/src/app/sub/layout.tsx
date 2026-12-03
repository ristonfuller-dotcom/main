import { runDailyChecksSoon } from "@/lib/sub-emails";
import Link from "next/link";
import { requireSub } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { paperworkStatus } from "@/lib/sub-paperwork";
import { PaperworkBanner } from "@/components/PaperworkBanner";

export default async function SubLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireSub();
  runDailyChecksSoon(); // bid-due and paperwork reminders, at most once an hour
  const supabase = await createClient();
  const [{ data: company }, { data: sub }, status] = await Promise.all([
    supabase.from("company_settings").select("name").single(),
    supabase.from("subs").select("name").eq("id", profile.sub_id).maybeSingle(),
    paperworkStatus(supabase, profile.sub_id),
  ]);
  return (
    <>
      <header className="topbar no-print">
        <Link href="/sub" className="brand">
          {company?.name ?? "Sub portal"}
        </Link>
        <nav>
          <Link href="/sub">My work</Link>
          <Link href="/sub/schedule">Schedule</Link>
        </nav>
        <form action="/auth/signout" method="post" className="who">
          <span className="hide-sm">{(sub?.name as string) ?? profile.email}</span>
          <button type="submit">Sign out</button>
        </form>
      </header>
      <main className="page">
        <PaperworkBanner status={status} />
        {children}
      </main>
    </>
  );
}
