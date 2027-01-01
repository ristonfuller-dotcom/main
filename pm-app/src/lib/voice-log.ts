// Daily log by voice: what the phone and the server share.

/** Longest one recording runs. More to say? Tap Talk again: it's added to the same day. */
export const MAX_LOG_SECONDS = 5 * 60;
/** Five minutes is about 1.2 MB at the quality asked for; an iPhone that ignores that can reach 5 MB. */
export const MAX_LOG_BYTES = 6 * 1024 * 1024;

/** The log as it's written on screen, every box a string so it can be fixed by hand. */
export type LogDraft = { log_date: string; weather: string; temp_f: string; crew_count: string; work_done: string; issues: string };

/** What the server sends back for a recording. */
export type WrittenUp = {
  heard: string;
  draft: LogDraft;
  /** Things to look at before saving: a name or number that wasn't clear. */
  check: string[];
};

/** One recording kept on this phone until its log is saved or it's thrown away. */
export type Take = {
  id: string;
  ownerId: string;
  projectId: string;
  job: string;
  /** The Alaska day it was said, which is the log's day however late it's sent. */
  day: string;
  startedAt: number;
  /** Last time the recording was still running, so one cut off by a crash can be told from a live one. */
  beat: number;
  seconds: number;
  mime: string;
  state: "recording" | "waiting" | "draft";
  /** Why the server wouldn't write it up. Set = wait for a tap instead of trying again by itself. */
  problem?: string;
  written?: WrittenUp;
  /** The draft as last sent when no answer came back: it may have been saved. */
  sent?: string;
};

export const BEAT_GONE_MS = 10_000;

/** A recording that stopped without saying so (page closed, phone died): what was kept is ready to write up. */
export const cutOff = (t: Take, now: number) => t.state === "recording" && now - t.beat > BEAT_GONE_MS;

/** How long to wait before try n (0 = the first retry) while there's no signal. */
export const retryIn = (n: number) => Math.min(120, 5 * 2 ** n) * 1000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().startsWith(v);

/** The day the log is for: the day named ("this is for yesterday"), if it's one of the 14 before the recording. */
export function logDay(named: unknown, said: string): string {
  if (!isDay(named) || named > said) return said;
  return Date.parse(`${said}T12:00:00Z`) - Date.parse(`${named}T12:00:00Z`) <= 14 * 86400000 ? named : said;
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
