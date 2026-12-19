import { runDailyChecksSoon } from "@/lib/sub-emails";
import { SideNav } from "@/components/SideNav";
import { MorningGreeting } from "@/components/MorningGreeting";
import { requireStaff } from "@/lib/auth";
import { ROLE_LABEL, todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";
import { cookies } from "next/headers";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireStaff();
  runDailyChecksSoon(); // bid-due and paperwork reminders, at most once an hour
  const supabase = await createClient();
  const isOwner = profile.role === "owner";
  const [clients, { count }, { data: company }, { count: lateCount }, { data: greetAudio }] = await Promise.all([
    clientFeaturesOn(),
    supabase.from("sub_invoices").select("id", { count: "exact", head: true }).eq("status", "submitted"),
    supabase.from("company_settings").select("name").maybeSingle(),
    // "Waiting on" items that are late or due today.
    supabase.from("waiting_items").select("id", { count: "exact", head: true }).is("done_at", null).lte("due_date", todayLocal()),
    // The owner's own greeting audio, if one was uploaded in Settings.
    isOwner
      ? supabase.from("documents").select("id").eq("doc_kind", "greeting_audio").order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const cname = (company?.name as string | undefined)?.trim();
  const brand = cname && cname !== "Your Company" ? cname : "Job Manager";
  const waiting = count ?? 0;
  const who = `${profile.full_name || profile.email} · ${ROLE_LABEL[profile.role]}`;
  const main = [
    { href: "/today", label: "Today" },
    { href: "/waiting", label: "Waiting on", short: "Waiting", count: lateCount ?? 0 },
    { href: "/projects", label: "Jobs" },
    { href: "/bills", label: "Bills", count: waiting },
    { href: "/schedule", label: "Schedule" },
    { href: "/subs", label: "Subs" },
    { href: "/equipment", label: "Equipment" },
  ];
  const more = [
    ...(clients ? [{ href: "/clients", label: "Clients" }, { href: "/catalog", label: "Price list" }] : []),
    { href: "/cost-history", label: "Cost history ($/sf by job)" },
    { href: "/bid-helper", label: "Bid helper ($/sf)" },
    { href: "/vendors", label: "Vendor ledgers" },
    { href: "/schedule/history", label: "Schedule history" },
    { href: "/subs/paperwork", label: "Sub paperwork report" },
    { href: "/import", label: "Import from Yardi" },
    { href: "/settings", label: "Settings" },
  ];
  // A leftover "look at their portal" cookie blocks buttons; offer to clear it.
  const staleLook = (await cookies()).has("pm_view_as");
  return (
    <div className="shell">
      <SideNav brand={brand} main={main} more={more} who={who} />
      <main className="page">
        {staleLook && (
          <p className="error">
            The portal look-only view is still on, so buttons won&apos;t save. <a href="/view-as/exit">Turn it off</a>
          </p>
        )}
        {children}
      </main>
      {isOwner ? (
        <MorningGreeting
          fullName={profile.full_name ?? null}
          counts={{ bills: waiting, waitingDue: lateCount ?? 0 }}
          audioUrl={greetAudio?.id ? `/files/${greetAudio.id as string}` : null}
        />
      ) : null}
    </div>
  );
}
