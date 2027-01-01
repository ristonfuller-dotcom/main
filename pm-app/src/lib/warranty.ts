// One-year warranties. The subs' year runs from the day the building was finished; a buyer's
// year runs from their closing. Either end date can be typed in instead of the usual year.
import { date } from "./format";

export type WarrantyJob = { id: string; name: string; warranty_start: string | null; warranty_end?: string | null };
export type WarrantySale = { id: string; unit: string | null; buyer: string | null; closed_on: string; ends_on: string | null };

/** The same date a year later (Feb 29 ends on Feb 28). */
export function yearLater(start: string): string {
  const [y, m, d] = start.split("-").map(Number);
  const day = m === 2 && d === 29 ? 28 : d;
  return `${y + 1}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The last day covered: the typed end date, else a year from the start. */
export const warrantyEnd = (start: string | null | undefined, typed?: string | null): string | null => (start ? typed || yearLater(start) : null);
export const saleEnd = (s: Pick<WarrantySale, "closed_on" | "ends_on">) => s.ends_on || yearLater(s.closed_on);
export const saleName = (s: Pick<WarrantySale, "unit" | "buyer">) => [s.unit || "Whole building", s.buyer].filter(Boolean).join(", ");

/** Whole days from one date to another. */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** Where one warranty stands today, in plain words. */
export function warrantyStatus(start: string | null, end: string | null, today: string): { state: "unset" | "ahead" | "on" | "over"; text: string } {
  if (!start || !end) return { state: "unset", text: "No date yet" };
  if (today < start) return { state: "ahead", text: `Starts ${date(start)}, ends ${date(end)}` };
  if (today > end) return { state: "over", text: `Ended ${date(end)}` };
  const left = daysBetween(today, end);
  return { state: "on", text: `Ends ${date(end)} (${left === 0 ? "today" : `${days(left)} left`})` };
}

/** The buyer is still covered after the subs' year is over: from when, to when, and how long. Null when they aren't. */
export function buyerGap(subsEnd: string | null, sale: Pick<WarrantySale, "closed_on" | "ends_on">): string | null {
  const end = saleEnd(sale);
  if (!subsEnd || end <= subsEnd) return null;
  return `The subs' year ends ${date(subsEnd)}, ${days(daysBetween(subsEnd, end))} before this buyer's. Repairs reported in between are on us.`;
}

/** Which year a repair was reported after. Unknown dates are never called late. */
export function reportedAfter(reported: string | null, subsEnd: string | null, sale?: Pick<WarrantySale, "closed_on" | "ends_on"> | null): string | null {
  if (!reported) return null;
  const subs = !!subsEnd && reported > subsEnd;
  const buyer = !!sale && reported > saleEnd(sale);
  return buyer ? "After the buyer's year" : subs ? "After the subs' year" : null;
}

/** Jobs whose subs' year ends between today and `until`, soonest first. */
export function endingSoon<T extends WarrantyJob>(jobs: T[], today: string, until: string): (T & { ends: string })[] {
  return jobs
    .flatMap((j) => {
      const ends = warrantyEnd(j.warranty_start, j.warranty_end);
      return ends && ends >= today && ends <= until ? [{ ...j, ends }] : [];
    })
    .sort((a, b) => a.ends.localeCompare(b.ends));
}
