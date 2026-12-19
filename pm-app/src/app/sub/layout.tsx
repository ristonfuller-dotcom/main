import { runDailyChecksSoon } from "@/lib/sub-emails";
import { SideNav } from "@/components/SideNav";
import { loadPortal } from "@/lib/sub-portal";
import { PaperworkBanner } from "@/components/PaperworkBanner";
import { PreviewBanner } from "@/components/PreviewBanner";
import { getPreview } from "@/lib/preview";

export default async function SubLayout({ children }: { children: React.ReactNode }) {
  const p = await loadPortal();
  if (!(await getPreview())) runDailyChecksSoon(); // bid-due and paperwork reminders, at most once an hour
  // Left menu on a PC, bottom tabs on a phone (Home, Bids, Jobs, Money, More).
  const main = [
    { href: "/sub", label: "Home" },
    { href: "/sub/bids", label: "Bids", count: p.toBid.length },
    { href: "/sub/jobs", label: "Jobs", count: p.toSign.length },
    { href: "/sub/money", label: "Money", count: p.waivers.length + p.rejected.length },
    { href: "/sub/paperwork", label: p.paper.blocked ? "Paperwork 🔒" : "Paperwork", count: p.paper.blocked ? 1 : 0 },
    { href: "/sub/schedule", label: "Schedule" },
  ];
  return (
    <>
    <PreviewBanner />
    <div className="shell sub-portal">
      {/* The signed-in sub's own company name, not ours */}
      <SideNav brand={p.subName} home="/sub" main={main} more={[]} who={p.me.email} />
      <main className="page">
        <PaperworkBanner status={p.paper} />
        {children}
      </main>
    </div>
    </>
  );
}
