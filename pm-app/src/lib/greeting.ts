/**
 * Jarvis morning greeting (owner only): the first time the app is opened each day
 * (Alaska time), play a short original whoosh and say "Good morning, Mr. Fuller".
 * Pure helpers here so they can be tested; the sound itself is in components/MorningGreeting.tsx.
 * Both the on/off switch and "already greeted today" live in this device's browser storage.
 */
export const GREET_OFF_KEY = "jm_greet_off"; // "1" = switched off on this device
export const GREET_DAY_KEY = "jm_greet_day4"; // renamed when the sound changes, so the next open plays it once // Alaska date (YYYY-MM-DD) of the last greeting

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

export type GreetCounts = { bills: number; waitingDue: number };

const plural = (n: number, one: string, many: string) => `${n === 1 ? "one" : n} ${n === 1 ? one : many}`;

/**
 * What Jarvis says, one sentence per line (spoken with short pauses between).
 * Original butler-style wording, filled in with real counts from Job Manager.
 */
export function greetingScript(fullName: string | null | undefined, hour: number, c: GreetCounts): string[] {
  const lines = [greetingLine(fullName, hour), "Welcome back. All systems are online."];
  const news: string[] = [];
  if (c.bills > 0) news.push(`${plural(c.bills, "sub bill is", "sub bills are")} waiting for your approval`);
  if (c.waitingDue > 0) news.push(`${plural(c.waitingDue, "item on your waiting list is", "items on your waiting list are")} due or late`);
  if (news.length === 0) lines.push("Nothing needs your attention yet. The jobs are quiet.");
  else lines.push(cap(news.join(", and ")) + ".");
  lines.push(hour < 12 ? "Today's list is up. Shall we begin?" : "Your list is up whenever you're ready.");
  return lines;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
