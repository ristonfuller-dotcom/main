/**
 * Jarvis greeting (owner only). Two lines, nothing else:
 * - "Good morning, Mr. Fuller." the first time the app is opened on a morning (Alaska time).
 * - "Good night, Mr. Fuller." when the owner presses Good night at the evening shutdown.
 * Pure helpers here so they can be tested; the sound itself is in components/MorningGreeting.tsx.
 * Both the on/off switch and "already greeted today" live in this device's browser storage.
 */
export const GREET_OFF_KEY = "jm_greet_off"; // "1" = switched off on this device
// Alaska date (YYYY-MM-DD) of the last morning greeting. Renamed when the greeting changes, so the next morning open plays it once.
export const GREET_DAY_KEY = "jm_greet_day5";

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

/** The morning greeting plays on its own only from 4:00 AM until noon (Alaska time). */
export const MORNING_FROM = 4;
export const MORNING_UNTIL = 12;
export function isMorning(hour: number): boolean {
  return hour >= MORNING_FROM && hour < MORNING_UNTIL;
}

/** "Mr. Fuller" from a full name; Fuller when the name is blank (both owners are Fullers). */
export function mrName(fullName: string | null | undefined): string {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  const last = parts.length >= 2 ? parts[parts.length - 1] : "Fuller";
  return `Mr. ${last.replace(/[^A-Za-z'’-]/g, "") || "Fuller"}`;
}

export type GreetPart = "morning" | "night";

/** Everything Jarvis says: "Good morning, Mr. Fuller." or "Good night, Mr. Fuller." */
export function greetingLine(fullName: string | null | undefined, part: GreetPart): string {
  return `Good ${part}, ${mrName(fullName)}.`;
}

export const GREET_SOUND_KEY = "jm_greet_sound"; // which sound plays on this device
export const GREET_SOUNDS = [
  { id: "deep-space", name: "Deep space arrival" },
  { id: "angel-choir", name: "Angel choir" },
  { id: "crystal", name: "Crystal shimmer" },
  { id: "awakening", name: "Awakening (epic)" },
  { id: "none", name: "No sound, voice only" },
] as const;
export type GreetSound = (typeof GREET_SOUNDS)[number]["id"];
export const DEFAULT_SOUND: GreetSound = "deep-space";
export function soundFor(id: string | null | undefined): GreetSound {
  return (GREET_SOUNDS.find((s) => s.id === id)?.id ?? DEFAULT_SOUND) as GreetSound;
}
