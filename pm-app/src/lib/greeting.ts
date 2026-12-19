/**
 * Jarvis morning greeting (owner only): the first time the app is opened each day
 * (Alaska time), play a short original whoosh and say "Good morning, Mr. Fuller".
 * Pure helpers here so they can be tested; the sound itself is in components/MorningGreeting.tsx.
 * Both the on/off switch and "already greeted today" live in this device's browser storage.
 */
export const GREET_OFF_KEY = "jm_greet_off"; // "1" = switched off on this device
export const GREET_DAY_KEY = "jm_greet_day3"; // renamed when the sound changes, so the next open plays it once // Alaska date (YYYY-MM-DD) of the last greeting

const TZ = "America/Anchorage";

/** Today's date in Alaska as YYYY-MM-DD. */
export function alaskaDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The hour (0-23) in Alaska. */
export function alaskaHour(now: Date = new Date()): number {
  const h = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(now);
  return Number(h) % 24;
}

/** "Mr. Fuller" from a full name; Fuller when the name is blank (both owners are Fullers). */
export function mrName(fullName: string | null | undefined): string {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  const last = parts.length >= 2 ? parts[parts.length - 1] : "Fuller";
  return `Mr. ${last.replace(/[^A-Za-z'’-]/g, "") || "Fuller"}`;
}

/** What Jarvis says: morning before noon, then afternoon, then evening. */
export function greetingLine(fullName: string | null | undefined, hour: number): string {
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  return `Good ${part}, ${mrName(fullName)}.`;
}
