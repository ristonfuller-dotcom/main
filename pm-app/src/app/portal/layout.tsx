import { requireClient } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PortalNav } from "@/components/PortalNav";
import { Presence } from "@/components/Presence";
import { canSign, loadOwnerJobs } from "@/lib/owner-portal";
import { loadOwnerWarranties } from "@/lib/owner-warranty";
import { walkReady } from "@/lib/owner-walkthrough";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireClient();
  const supabase = await createClient();
  const [{ data: company }, jobs, warranties] = await Promise.all([supabase.from("company_settings").select("name").single(), loadOwnerJobs(supabase), loadOwnerWarranties()]);
  const cname = (company?.name as string | undefined)?.trim();
  const brand = cname && cname !== "Your Company" ? cname : "Your projects";
  const needs = jobs.reduce((s, j) => s + j.needs.length, 0);
  const cosWaiting = jobs.reduce((s, j) => s + j.cos.filter(canSign).length, 0);
  const contractWaiting = jobs.filter((j) => j.contract?.sent_at && !j.contract.signed_at).length;
  // Someone buying a finished building never gets an invoice here, so that page waits for the first one.
  const invoiced = jobs.some((j) => j.invoices.some((i) => i.status !== "void"));
  // The first four are the tabs on a phone.
  const warranty = warranties.length ? [{ href: "/portal/warranty", label: "Warranty" }] : [];
  // A buyer of one unit has a warranty and no job of their own, so the rest would be empty.
  const items = !jobs.length && warranties.length ? [{ href: "/portal", label: "Home" }, ...warranty] : [
    { href: "/portal", label: "Home", count: needs },
    ...warranty,
    { href: "/portal/schedule", label: "Schedule" },
    { href: "/portal/change-orders", label: "Change orders", short: "Changes", count: cosWaiting },
    ...(jobs.some((j) => j.walk) ? [{ href: "/portal/walk-through", label: "Walk-through list", short: "List", count: jobs.filter((j) => j.walk && walkReady(j.walk)).length }] : []),
    ...(invoiced ? [{ href: "/portal/invoices", label: "Invoices" }] : []),
    { href: "/portal/contract", label: "Contract", count: contractWaiting },
    ...(jobs.some((j) => j.selections > 0) ? [{ href: "/portal/selections", label: "Selections" }] : []),
    { href: "/portal/files", label: "Photos and files" },
    { href: "/portal/ask", label: "Questions and changes" },
  ];
  return (
    <div className="shell portal-shell">
      <PortalNav brand={brand} items={items} who={profile.full_name || profile.email} />
      <main className="page">{children}</main>
      <Presence />
    </div>
  );
}
