import { toNumber } from "./estimate-math";

/** Trimmed text from a form, or null when blank. */
export function text(fd: FormData, key: string): string | null {
  const v = fd.get(key);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

export function num(fd: FormData, key: string, fallback = 0): number {
  return toNumber(fd.get(key), fallback);
}

export function bool(fd: FormData, key: string): boolean {
  const v = fd.get(key);
  return v === "on" || v === "true" || v === "1";
}

/** A percent typed by a person (5 means 5%) stored as a fraction (0.05). */
export function percentAsFraction(fd: FormData, key: string): number {
  return Math.max(0, toNumber(fd.get(key), 0)) / 100;
}

/**
 * A path on this site to send someone to, or the fallback. Blocks addresses
 * that would leave the site ("//evil.com", "/\evil.com", "https://...").
 */
export function safePath(v: unknown, fallback = "/"): string {
  return typeof v === "string" && /^\/(?![/\\])[^\\\s]*$/.test(v) ? v : fallback;
}

/**
 * "How long will your work take?" in days: a whole number from 1 to 999, or
 * null when left blank. Throws a plain message when it isn't a number of days.
 */
export function workDays(fd: FormData, key = "work_days"): number | null {
  const raw = text(fd, key)?.replace(/\s*days?$/i, "");
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new Error("For how long, enter a whole number of days (like 10).");
  return n;
}
