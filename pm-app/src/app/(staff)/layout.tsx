import { runDailyChecksSoon } from "@/lib/sub-emails";
import { SideNav } from "@/components/SideNav";
import { MorningGreeting } from "@/components/MorningGreeting";
import { JarvisBriefing } from "@/components/JarvisBriefing";
import { JarvisCarryBar } from "@/components/JarvisCarryBar";
import { Presence } from "@/components/Presence";
import { requireStaff } from "@/lib/auth";
import { ROLE_LABEL, todayLocal } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { clientFeaturesOn } from "@/lib/settings";
import { briefingWindow } from "@/lib/jarvis/briefing-text";
import { greetingFiles } from "@/lib/files";

export default async function StaffLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireStaff();
  runDailyChecksSoon(); // bid-due and paperwork reminders, at most once an hour
  const supabase = await createClient();
  const isOwner = profile.role === "owner";
  const inWindow = isOwner && briefingWindow();
  const [
    clients,
    { count },
    { data: company },
    { count: lateWaiting },
    { count: latePlanned },
    { count: lateDue },
    greet,
    { data: briefing },
    { count: extraAsks },
  ] = await Promise.all([
    clientFeaturesOn(),
    supabase
      .from("sub_invoices")
      .select("id", { count: "exact", head: true })
      .eq("status", "submitted"),
    supabase.from("company_settings").select("name").maybeSingle(),
    // "Waiting on" items that are late or due today.
    supabase
      .from("waiting_items")
      .select("id", { count: "exact", head: true })
      .is("done_at", null)
      .lte("due_date", todayLocal()),
    // Our own to-dos for today or carried over, the same ones Today's My list shows.
    supabase
      .from("todos")
      .select("id", { count: "exact", head: true })
      .is("done_at", null)
      .is("assigned_sub_id", null)
      .lte("planned_for", todayLocal()),
    supabase
      .from("todos")
      .select("id", { count: "exact", head: true })
      .is("done_at", null)
      .is("assigned_sub_id", null)
      .is("planned_for", null)
      .lte("due_date", todayLocal()),
    // The owner's opening music and morning voice, if uploaded in Settings.
    isOwner ? greetingFiles(supabase) : Promise.resolve(null),
    // Has today's Jarvis morning briefing played on any device yet? (Only asked 5 AM-noon on workdays.)
    inWindow
      ? supabase
          .from("jarvis_briefings")
          .select("played_at")
          .eq("user_id", profile.id)
          .eq("day", todayLocal())
          .maybeSingle()
      : Promise.resolve({ data: null }),
    // Extra work subs asked about, waiting for a yes or no.
    supabase
      .from("sub_extra_requests")
      .select("id", { count: "exact", head: true })
      .eq("status", "open"),
  ]);
  const briefingOn = inWindow
    ? (
        await supabase
          .from("company_settings")
          .select("briefing_on")
          .maybeSingle()
      ).data?.briefing_on !== false
    : false;
  const briefingDue = briefingOn && !briefing?.played_at;
  const cname = (company?.name as string | undefined)?.trim();
  const brand = cname && cname !== "Your Company" ? cname : "Job Manager";
  const waiting = (count ?? 0) + (extraAsks ?? 0);
  const who = `${profile.full_name || profile.email} · ${ROLE_LABEL[profile.role]}`;
  const main = [
    { href: "/today", label: "Today" },
    {
      href: "/list",
      label: "To-do list",
      short: "To-dos",
      count: (lateWaiting ?? 0) + (latePlanned ?? 0) + (lateDue ?? 0),
      also: "/waiting",
    },
    { href: "/projects", label: "Jobs" },
    { href: "/bills", label: "Bills", count: waiting },
    { href: "/schedule", label: "Schedule" },
    { href: "/subs", label: "Subs" },
    { href: "/equipment", label: "Equipment" },
  ];
  const more = [
    ...(clients
      ? [
          { href: "/clients", label: "Clients" },
          { href: "/catalog", label: "Price list" },
        ]
      : []),
    { href: "/cost-history", label: "Cost history ($/sf by job)" },
    { href: "/ballpark", label: "Ballpark a building" },
    { href: "/bid-helper", label: "Bid helper ($/sf)" },
    { href: "/signed", label: "Signed papers" },
    { href: "/vendors", label: "Vendor ledgers" },
    { href: "/quickbooks-costs", label: "QuickBooks costs" },
    { href: "/schedule/history", label: "Schedule history" },
    { href: "/wind", label: "Wind" },
    { href: "/subs/paperwork", label: "Sub paperwork report" },
    { href: "/import", label: "Import from Yardi" },
    ...(isOwner
      ? [
          { href: "/activity", label: "Sign-in activity" },
          { href: "/choose", label: "Test logins" },
        ]
      : []),
    { href: "/settings", label: "Settings" },
  ];
  return (
    <div className="shell">
      <SideNav brand={brand} main={main} more={more} who={who} />
      <main className="page">{children}</main>
      <Presence watch={isOwner} />
      {isOwner ? (
        <MorningGreeting
          fullName={profile.full_name ?? null}
          audioUrl={
            greet?.greeting_audio ? `/files/${greet.greeting_audio.id}` : null
          }
        />
      ) : null}
      {isOwner ? <JarvisBriefing due={briefingDue} /> : null}
      {isOwner ? <JarvisCarryBar /> : null}
    </div>
  );
}
