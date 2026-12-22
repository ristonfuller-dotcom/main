// The status report's facts: threat level, storms, weather, roll call, daylight, the most
// overdue thing and the win of the day. All worked out here from the app's data and the
// forecast, so Claude only chooses the words. The specifics (this week's work, money,
// bills) are left to their own questions.
import type { Gathered } from "./gather";
import { sunDay, daylightChange } from "./sun";
import { daysBetween, stormsIn, type Storm } from "./storms";
import type { Weather } from "./weather";

export type Level = "green" | "amber" | "red";
/** What the screen does with a status report: ring color, and storm mode. */
export type Mood = { level: Level; storm: boolean };
export type Win = { text: string; when: string };

export type Report = {
  level: Level;
  why: string[];
  alerts: { event: string; headline: string; ends: string | null }[];
  storms: Storm[];
  weather: ReturnType<typeof shortWeather> | null;
  rollCall: { job: string; call: "go" | "watch" | "problem"; lateTasks: number; mostLate: string | null }[];
  daylight: { hours: number; minutes: number; changeMin: number; gainedSinceSolsticeMin: number | null; daysSinceSolstice: number | null };
  mostOverdue: { what: string; job: string | null; daysLate: number } | null;
  win: Win | null;
};

/** The forecast in few words: now, today, tomorrow, and the days after. */
export function shortWeather(w: Weather, today: string) {
  const day = (d: Weather["days"][number]) => ({ date: d.date, name: d.name, high: d.high, low: d.low, sky: d.summary, gustMph: d.gustMaxMph, snowIn: d.snowIn, precipPct: d.precipPct });
  const ahead = w.days.filter((d) => d.date > today);
  return {
    place: w.place,
    now: w.now,
    today: w.today ? day(w.today) : null,
    tomorrow: ahead[0] && daysBetween(today, ahead[0].date) === 1 ? day(ahead[0]) : null,
    laterThisWeek: ahead.filter((d) => daysBetween(today, d.date) > 1).map(day),
  };
}

const SEVERE = /^(extreme|severe)$/i;
/** A critical-path task this many days late makes the whole report red. */
const RED_DAYS_LATE = 14;

export function buildReport(g: Gathered, wins: Win[]): Report {
  const today = g.facts.clock.day;
  const w = g.facts.weather;
  const storms = w ? stormsIn(w, g.active, today) : [];
  const why: string[] = [];
  let level: Level = "green";
  const raise = (to: Level, reason: string) => {
    if (to === "red" || level === "green") level = to;
    why.push(reason);
  };

  for (const a of w?.alerts ?? []) raise(SEVERE.test(a.severity) ? "red" : "amber", a.event);
  for (const s of storms) raise(s.daysAway <= 1 ? "red" : "amber", `Storm ${s.when}: ${s.what}`);
  const veryLate = g.late.filter((t) => t.critical && daysBetween(t.due, today) >= RED_DAYS_LATE);
  if (veryLate.length) raise("red", `${count(veryLate.length, "critical task")} more than two weeks late`);
  else if (g.late.length) raise("amber", `${count(g.late.length, "late task")}`);
  const waitingLate = g.facts.waiting.filter((x) => x.late).length;
  if (waitingLate) raise("amber", `${count(waitingLate, "late waiting-on item")}`);

  const rollCall = g.jobs.map((job) => {
    const late = g.late.filter((t) => t.job === job).sort((a, b) => a.due.localeCompare(b.due));
    const bad = late.length >= 3 || late.some((t) => t.critical);
    return { job, call: late.length ? (bad ? ("problem" as const) : ("watch" as const)) : ("go" as const), lateTasks: late.length, mostLate: late[0]?.task ?? null };
  });

  const overdue = [
    ...g.late.map((t) => ({ what: t.task, job: t.job as string | null, due: t.due })),
    ...g.facts.waiting.filter((x) => x.late).map((x) => ({ what: x.title, job: x.job, due: x.due_date! })),
    ...g.facts.todayList.filter((x) => x.late).map((x) => ({ what: x.title, job: x.job, due: x.due_date! })),
  ].sort((a, b) => a.due.localeCompare(b.due))[0];

  return {
    level,
    why,
    alerts: (w?.alerts ?? []).map((a) => ({ event: a.event, headline: a.headline, ends: a.ends })),
    storms,
    weather: w ? shortWeather(w, today) : null,
    rollCall,
    daylight: daylight(today, g.place.lat, g.place.lon),
    mostOverdue: overdue ? { what: overdue.what, job: overdue.job, daysLate: daysBetween(overdue.due, today) } : null,
    win: wins[0] ?? null,
  };
}

/** Daylight today, and how much has come back since the winter solstice (Dec 21 to June 20). */
export function daylight(today: string, lat: number, lon: number): Report["daylight"] {
  const total = Math.round(sunDay(today, lat, lon).daylightMin);
  const [y, md] = [Number(today.slice(0, 4)), today.slice(5)];
  const solstice = md >= "12-21" ? `${y}-12-21` : md <= "06-20" ? `${y - 1}-12-21` : null;
  return {
    hours: Math.floor(total / 60),
    minutes: total % 60,
    changeMin: Math.round(daylightChange(today, lat, lon) * 10) / 10,
    gainedSinceSolsticeMin: solstice ? Math.max(0, total - Math.round(sunDay(solstice, lat, lon).daylightMin)) : null,
    daysSinceSolstice: solstice ? daysBetween(solstice, today) : null,
  };
}

/** Storm mode: a storm within three days, or a severe weather alert now. */
export function moodOf(r: Report, severeAlert: boolean): Mood {
  return { level: r.level, storm: severeAlert || r.storms.some((s) => s.daysAway <= 3) };
}
export const hasSevereAlert = (w: Weather | null) => Boolean(w?.alerts.some((a) => SEVERE.test(a.severity)));

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const CALL = { go: "go", watch: "watch", problem: "problem" } as const;

/** The report on screen: one "Label: value" line per part, exact figures. */
export function reportLines(r: Report): string {
  const out = [`Threat level: ${r.level.toUpperCase()}${r.why.length ? `. ${r.why.join("; ")}` : ". Nothing pressing"}`];
  if (r.storms.length) out.push(`Storm watch: ${r.storms.map((s) => `${cap(s.when)}, ${s.what}${s.hits.length ? ` (hits ${s.hits.slice(0, 3).join(", ")})` : ""}`).join("; ")}`);
  else if (r.alerts.length) out.push(`Storm watch: ${r.alerts.map((a) => a.headline).join("; ")}`);
  const w = r.weather;
  if (w) {
    const hi = (d: { high: number | null; low: number | null; sky: string }) => [d.high != null ? `high ${d.high}°` : null, d.low != null ? `low ${d.low}°` : null, d.sky.toLowerCase() || null].filter(Boolean).join(", ");
    const bits = [w.now.tempF != null ? `Now ${w.now.tempF}°` : null, w.today ? `today ${hi(w.today)}` : null, w.tomorrow ? `tomorrow ${hi(w.tomorrow)}` : null].filter(Boolean);
    if (bits.length) out.push(`Weather: ${bits.join("; ")}`);
    if (w.laterThisWeek.length) out.push(`Week ahead: ${w.laterThisWeek.map((d) => `${d.name.slice(0, 3)} ${[d.high, d.low].map((t) => (t == null ? "–" : `${t}°`)).join("/")}`).join(", ")}`);
  } else out.push("Weather: The weather service couldn't be reached");
  if (r.rollCall.length) out.push(`Roll call: ${r.rollCall.map((j) => `${j.job} ${CALL[j.call]}${j.lateTasks ? ` (${j.lateTasks} late)` : ""}`).join(" · ")}`);
  const d = r.daylight;
  out.push(`Daylight: ${d.hours} h ${d.minutes} min${d.gainedSinceSolsticeMin ? `, up ${d.gainedSinceSolsticeMin} min since the solstice` : ""}`);
  if (r.mostOverdue) out.push(`Most overdue: ${r.mostOverdue.what}${r.mostOverdue.job ? ` (${r.mostOverdue.job})` : ""}, ${count(r.mostOverdue.daysLate, "day")} late`);
  if (r.win) out.push(`Win of the day: ${r.win.text}`);
  return out.join("\n");
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---- sign-offs -------------------------------------------------------------

/** Used when Claude repeats a sign-off from the last week. */
export const SIGNOFFS = [
  "I'll be here, sir. I'm always here.",
  "Carry on. I'll hold the fort, digitally speaking.",
  "That's the lot. Try not to buy any more lumber before lunch.",
  "Do go carefully out there. You're difficult to replace.",
  "I'll keep watch. You keep the coffee.",
  "End of report. The buildings remain, for now, upright.",
  "Off you go, sir. The mud won't track itself in.",
  "I'll be standing by, in the only posture I have.",
  "All yours, sir. I'd help carry things, but, well.",
  "That concludes the good news and the other kind.",
  "Back to work, then. One of us needs the exercise.",
  "I'll be quiet now. Do enjoy it.",
];
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();
export const lastSentence = (s: string) => s.trim().split(/(?<=[.!?])\s+/).at(-1) ?? "";

/** The sign-off to use: Claude's, unless it closed another report in the last week. */
export function freshSignoff(wanted: string, recent: string[], pick: (n: number) => number = (n) => Math.floor(Math.random() * n)): string {
  const used = new Set(recent.map(plain));
  const ok = (s: string) => Boolean(plain(s)) && !used.has(plain(lastSentence(s)));
  const w = wanted.replace(/\s+/g, " ").trim().slice(0, 160);
  if (ok(w)) return w;
  const left = SIGNOFFS.filter(ok);
  const from = left.length ? left : SIGNOFFS;
  return from[pick(from.length)];
}
