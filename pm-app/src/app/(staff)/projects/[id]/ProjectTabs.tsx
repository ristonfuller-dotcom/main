import Link from "next/link";
import { clientFeaturesOn } from "@/lib/settings";

type Tab = "overview" | "scope-map" | "budget" | "draws" | "scopes" | "cos" | "invoices" | "schedule" | "logs" | "todos" | "warranty" | "selections" | "owner";

/** The job's tabs, in the order the work happens. Client tabs only show when client features are on in Settings. */
export async function ProjectTabs({ id, active }: { id: string; active: Tab }) {
  const clients = await clientFeaturesOn();
  const tab = (key: Tab, href: string, label: string) => (
    <Link href={href} className={`btn small ${active === key ? "primary" : ""}`} aria-current={active === key ? "page" : undefined}>
      {label}
    </Link>
  );
  return (
    <nav className="row no-print job-tabs" aria-label="Job sections">
      {tab("overview", `/projects/${id}`, "Overview")}
      {tab("scopes", `/projects/${id}/scopes`, "Bids")}
      {tab("scope-map", `/projects/${id}/scope-map`, "Who owns it")}
      {tab("budget", `/projects/${id}/budget`, "Budget and costs")}
      {tab("schedule", `/projects/${id}/schedule`, "Schedule")}
      {tab("logs", `/projects/${id}/logs`, "Daily logs")}
      <Link href={`/list?job=${id}`} className="btn small">To-dos</Link>
      {tab("todos", `/projects/${id}/todos`, "Punch list")}
      {tab("draws", `/projects/${id}/draws`, "Draws")}
      {tab("warranty", `/projects/${id}/warranty`, "Warranty")}
      {clients && tab("owner", `/projects/${id}/owner`, "Owner portal")}
      {clients && tab("cos", `/projects/${id}/change-orders`, "Change orders")}
      {clients && tab("invoices", `/projects/${id}/invoices`, "Client invoices")}
      {clients && tab("selections", `/projects/${id}/selections`, "Selections")}
    </nav>
  );
}
