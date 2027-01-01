import { runDailyChecksSoon } from "@/lib/sub-emails";
import { SideNav } from "@/components/SideNav";
import { loadPortal } from "@/lib/sub-portal";
import { PaperworkBanner } from "@/components/PaperworkBanner";
import { Presence } from "@/components/Presence";
import { KeepForm } from "@/components/KeepForm";
import { SubSignUp } from "@/components/SubSignUp";

export default async function SubLayout({ children }: { children: React.ReactNode }) {
  const p = await loadPortal();
  runDailyChecksSoon(); // bid-due and paperwork reminders, at most once an hour
  // Left menu on a PC, bottom tabs on a phone (Home, Bids, Jobs, Money, More).
  const main = [
    { href: "/sub", label: "Home" },
    { href: "/sub/bids", label: "Bids", count: p.toBid.length },
    { href: "/sub/jobs", label: "Jobs", count: p.toSign.length + p.changes.length },
    { href: "/sub/money", label: "Money", count: p.waivers.length + p.rejected.length },
    { href: "/sub/paperwork", label: p.billingLocked ? "Paperwork 🔒" : "Paperwork", count: p.billingLocked ? 1 : 0 },
    { href: "/sub/schedule", label: "Schedule" },
  ];
  return (
    <div className="shell sub-portal">
      {/* The signed-in sub's own company name, not ours */}
      <SideNav brand={p.subName} home="/sub" main={main} more={[]} who={p.me.email} />
      <main className="page">
        {p.needsSignUp ? (
          <SubSignUp name={p.subName} />
        ) : (
          <>
            {p.hasWon && <PaperworkBanner status={p.paper} />}
            {children}
          </>
        )}
        {(p.company.phone || p.company.email) && (
          <p className="small muted no-print sub-help">
            Questions? {p.company.phone && <>Call {p.company.name ? `${p.company.name} at ` : ""}<a href={`tel:${p.company.phone.replace(/[^\d+]/g, "")}`}>{p.company.phone}</a></>}
            {p.company.phone && p.company.email ? " or email " : ""}
            {p.company.email && <>{p.company.phone ? "" : "Email "}<a href={`mailto:${p.company.email}`}>{p.company.email}</a></>}
          </p>
        )}
      </main>
      <KeepForm />
      <Presence />
    </div>
  );
}
