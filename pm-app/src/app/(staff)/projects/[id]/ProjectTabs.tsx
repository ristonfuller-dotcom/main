import Link from "next/link";

export function ProjectTabs({ id, active }: { id: string; active: "overview" | "budget" | "draws" | "scopes" | "cos" | "invoices" | "schedule" | "logs" | "todos" | "selections" }) {
  const tab = (key: typeof active, href: string, label: string) => (
    <Link href={href} className={`btn small ${active === key ? "primary" : ""}`}>
      {label}
    </Link>
  );
  return (
    <div className="row no-print" style={{ marginBottom: "1rem" }}>
      {tab("overview", `/projects/${id}`, "Overview")}
      {tab("budget", `/projects/${id}/budget`, "Budget and costs")}
      {tab("draws", `/projects/${id}/draws`, "Draws")}
      {tab("scopes", `/projects/${id}/scopes`, "Subs and scopes")}
      {tab("cos", `/projects/${id}/change-orders`, "Change orders")}
      {tab("invoices", `/projects/${id}/invoices`, "Client invoices")}
      {tab("schedule", `/projects/${id}/schedule`, "Schedule")}
      {tab("logs", `/projects/${id}/logs`, "Daily logs")}
      {tab("todos", `/projects/${id}/todos`, "To-dos and punch")}
      {tab("selections", `/projects/${id}/selections`, "Selections")}
    </div>
  );
}
