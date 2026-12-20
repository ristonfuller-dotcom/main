import { requireClient } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PortalNav } from "@/components/PortalNav";
import { Presence } from "@/components/Presence";
import { loadOwnerJobs } from "@/lib/owner-portal";
import { PreviewBanner } from "@/components/PreviewBanner";
import { getPreview } from "@/lib/preview";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireClient();
  const supabase = await createClient();
  const [{ data: company }, jobs] = await Promise.all([supabase.from("company_settings").select("name").single(), loadOwnerJobs(supabase)]);
  const cname = (company?.name as string | undefined)?.trim();
  const brand = cname && cname !== "Your Company" ? cname : "Your projects";
  const needs = jobs.reduce((s, j) => s + j.needs.length, 0);
  const cosWaiting = jobs.reduce((s, j) => s + j.cos.filter((c) => c.status === "sent").length, 0);
  const contractWaiting = jobs.filter((j) => j.contract?.sent_at && !j.contract.signed_at).length;
  const items = [
    { href: "/portal", label: "Home", count: needs },
    { href: "/portal/contract", label: "Contract", count: contractWaiting },
    { href: "/portal/change-orders", label: "Change orders", short: "Changes", count: cosWaiting },
    { href: "/portal/invoices", label: "Invoices" },
    { href: "/portal/schedule", label: "Schedule" },
    ...(jobs.some((j) => j.selections > 0) ? [{ href: "/portal/selections", label: "Selections" }] : []),
    { href: "/portal/files", label: "Photos and files" },
  ];
  return (
    <>
    <PreviewBanner />
    <div className="shell portal-shell">
      <PortalNav brand={brand} items={items} who={profile.full_name || profile.email} />
      <main className="page">{children}</main>
      {/* The owner looking at this portal isn't the client: don't log it as their visit. */}
      {!(await getPreview()) && <Presence />}
    </div>
    </>
  );
}
