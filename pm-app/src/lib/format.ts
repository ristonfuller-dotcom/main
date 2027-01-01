/**
 * The business's time zone. The server runs on UTC, which is 8 or 9 hours
 * ahead of Alaska, so "today" has to be worked out here, not from the clock.
 */
export const APP_TIME_ZONE = process.env.APP_TIME_ZONE || "America/Anchorage";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function money(n: number | string | null | undefined): string {
  if (n === null || n === undefined || n === "") return "—";
  return usd.format(Number(n));
}

const whole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
/** Whole dollars, for rough numbers where cents are noise. */
export function wholeDollars(n: number): string {
  return whole.format(n);
}

/** Three figures: a ballpark that shows single dollars looks surer than it is. */
export function roughDollars(n: number): string {
  const step = n ? 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(n))) - 2) : 1;
  return whole.format(Math.round(n / step) * step);
}

export function date(d: string | null | undefined): string {
  if (!d) return "—";
  // Plain dates (YYYY-MM-DD) are shown as-is to avoid time-zone shifts.
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const [y, m, day] = d.split("-").map(Number);
    return new Date(y, m - 1, day).toLocaleDateString("en-US", { dateStyle: "medium" });
  }
  return new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: APP_TIME_ZONE });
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
  signed: "Planning, signed",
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

/** The calendar date (YYYY-MM-DD) of a moment, in the business's time zone. */
export function localDate(when: Date | string | number = new Date()): string {
  return new Date(when).toLocaleDateString("en-CA", { timeZone: APP_TIME_ZONE });
}

/** Today's date (YYYY-MM-DD) in the business's time zone, plus or minus some days. */
export function todayLocal(offsetDays = 0): string {
  const d = new Date(`${localDate()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}
