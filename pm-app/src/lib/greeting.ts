/**
 * Jarvis greeting (owner only). The recorded lines, and the caption until the live one arrives
 * (the live morning line, new each day, is lib/jarvis/morning.ts):
 * - "Good morning, Mr. Fuller." the first time the app is opened on a morning (Alaska time).
 * - "Good night, Mr. Fuller." when the owner presses Good night at the evening shutdown.
 * Pure helpers here so they can be tested; the sound itself is in components/MorningGreeting.tsx.
 * Both the on/off switch and "already greeted today" live in this device's browser storage.
 */
export const GREET_OFF_KEY = "jm_greet_off"; // "1" = switched off on this device
// Alaska date (YYYY-MM-DD) of the last morning greeting. Renamed when the greeting changes, so the next morning open plays it once.
export const GREET_DAY_KEY = "jm_greet_day5";
// "1" = Settings > Play on next open: the greeting plays the next time Job Manager opens, at any hour, then this clears.
export const GREET_NEXT_KEY = "jm_greet_next";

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

/**
 * The opening music: only its first 45 seconds play, at full volume for 20 seconds, then a slow fade
 * out over the last 25. Jarvis's morning voice comes in 5 seconds into the fade (at 25 seconds),
 * over the music. A clip shorter than 45 seconds fades over what it has.
 */
export const OPENING_SECONDS = 45;
export const OPENING_FADE_SECONDS = 25;
export const VOICE_INTO_FADE_SECONDS = 5;
export function openingTimeline(clipSeconds: number): { length: number; fadeStart: number; voiceAt: number } {
  const length = Math.max(0, Math.min(OPENING_SECONDS, Number.isFinite(clipSeconds) ? clipSeconds : OPENING_SECONDS));
  const fadeStart = Math.max(0, length - OPENING_FADE_SECONDS);
  const voiceAt = Math.min(length, fadeStart + VOICE_INTO_FADE_SECONDS);
  return { length, fadeStart, voiceAt };
}

/** When Jarvis starts talking, the music dips to a quarter volume within a second, then keeps fading to silence. */
export const VOICE_DUCK_LEVEL = 0.25;
export const VOICE_DUCK_SECONDS = 1;

/** The opening music's volume over time, as [seconds, volume 0-1] points joined by straight lines. */
export function openingVolume(clipSeconds: number): [number, number][] {
  const { length, fadeStart, voiceAt } = openingTimeline(clipSeconds);
  const slowFade = (t: number) => (t <= fadeStart ? 1 : Math.max(0, 1 - (t - fadeStart) / Math.max(0.001, length - fadeStart)));
  const duckAt = Math.min(length, voiceAt + VOICE_DUCK_SECONDS);
  return [
    [0, 1],
    [fadeStart, 1],
    [voiceAt, slowFade(voiceAt)],
    [duckAt, Math.min(VOICE_DUCK_LEVEL, slowFade(duckAt))],
    [length, 0],
  ];
}

/** The volume at a moment, from openingVolume's points. */
export function volumeAt(points: [number, number][], t: number): number {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    const [t0, v0] = points[i - 1];
    if (t <= t1) return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return points[points.length - 1][1];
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
