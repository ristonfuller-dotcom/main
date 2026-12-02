const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function money(n: number | string | null | undefined): string {
  if (n === null || n === undefined || n === "") return "—";
  return usd.format(Number(n));
}

export function date(d: string | null | undefined): string {
  if (!d) return "—";
  // Plain dates (YYYY-MM-DD) are shown as-is to avoid time-zone shifts.
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split("-").map(Number);
    return new Date(y, m - 1, day).toLocaleDateString("en-US", { dateStyle: "medium" });
  }
  return new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export const PROJECT_STATUSES = [
  "lead",
  "bidding",
  "signed",
  "active",
  "punch_list",
  "done",
  "lost",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  lead: "Planning",
  bidding: "Getting bids",
  signed: "Ready to build",
  active: "Building",
  punch_list: "Punch list",
  done: "Done",
  lost: "Dropped",
};

export const ESTIMATE_STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  sent: "Sent",
  viewed: "Viewed",
  signed: "Signed",
  declined: "Declined",
};

export const CONTRACT_TYPE_LABEL: Record<string, string> = {
  fixed_price: "Fixed price",
  cost_plus: "Cost-plus",
};

export const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  crew: "Crew",
  client: "Client",
  sub: "Sub",
  pending: "Waiting for access",
};

/** Tax rate is stored as a fraction (0.05); people type a percent (5). */
export function pct(rate: number | string | null | undefined): string {
  const n = Number(rate ?? 0) * 100;
  return `${Number(n.toFixed(3))}%`;
}

/** Today's date (YYYY-MM-DD) where the app runs, not in UTC. */
export function todayLocal(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString("en-CA");
}
