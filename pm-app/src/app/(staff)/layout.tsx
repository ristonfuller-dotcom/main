import { runDailyChecksSoon } from "@/lib/sub-emails";
import { SideNav } from "@/components/SideNav";
import { MorningGreeting } from "@/components/MorningGreeting";
import { Jarvis } from "@/components/Jarvis";
import { requireStaff } from "@/lib/auth";
import { ROLE_LABEL, todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";
import { briefingWindow } from "@/lib/jarvis/briefing-text";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireStaff();
  runDailyChecksSoon(); // bid-due and paperwork reminders, at most once an hour
  const supabase = await createClient();
  const isOwner = profile.role === "owner";
  const inWindow = isOwner && briefingWindow();
  const [clients, { count }, { data: company }, { count: lateCount }, { data: greetAudio }, { data: briefing }] = await Promise.all([
    clientFeaturesOn(),
    supabase.from("sub_invoices").select("id", { count: "exact", head: true }).eq("status", "submitted"),
    supabase.from("company_settings").select("name").maybeSingle(),
    // "Waiting on" items that are late or due today.
    supabase.from("waiting_items").select("id", { count: "exact", head: true }).is("done_at", null).lte("due_date", todayLocal()),
    // The owner's own greeting audio, if one was uploaded in Settings.
    isOwner
      ? supabase.from("documents").select("id").eq("doc_kind", "greeting_audio").order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
    // Has today's Jarvis morning briefing played on any device yet? (Only asked 5 AM-noon on workdays.)
    inWindow
      ? supabase.from("jarvis_briefings").select("played_at").eq("user_id", profile.id).eq("day", todayLocal()).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const briefingOn = inWindow ? (await supabase.from("company_settings").select("briefing_on").maybeSingle()).data?.briefing_on !== false : false;
  const briefingDue = briefingOn && !briefing?.played_at;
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
  return (
    <div className="shell">
      <SideNav brand={brand} main={main} more={more} who={who} />
      <main className="page">{children}</main>
      {isOwner ? (
        <MorningGreeting
          fullName={profile.full_name ?? null}
          counts={{ bills: waiting, waitingDue: lateCount ?? 0 }}
          audioUrl={greetAudio?.id ? `/files/${greetAudio.id as string}` : null}
          briefingDue={briefingDue}
        />
      ) : null}
      {isOwner ? <Jarvis briefingDue={briefingDue} /> : null}
    </div>
  );
}
