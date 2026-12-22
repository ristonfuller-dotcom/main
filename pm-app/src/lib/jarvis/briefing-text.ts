// The parts of the morning briefing that don't need the server: the Alaska
// clock, when the briefing plays, and the plain template used when there is no
// Anthropic key. Kept separate so they can be tested.
import { siteCondition } from "./intros";
import type { Weather } from "./weather";
import type { Concern } from "./concerns";

const TZ = "America/Anchorage";

export type Clock = { day: string; weekday: string; dateText: string; time: string; hour: number };

export function alaskaClock(now: Date = new Date()): Clock {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long" }).format(now);
  const dateText = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "long", day: "numeric" }).format(now);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(now);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(now)) % 24;
  return { day, weekday, dateText, time, hour };
}

/** Workdays (Monday to Friday), 5 AM to noon, Alaska time. */
export function briefingWindow(now: Date = new Date()): boolean {
  const c = alaskaClock(now);
  return c.hour >= 5 && c.hour < 12 && !["Saturday", "Sunday"].includes(c.weekday);
}

export type BriefingFacts = {
  clock: Clock;
  name: string | null;
  weather: Weather | null;
  weatherConcerns: Concern[];
  calendar: null | { time: string; title: string }[];
  deadlines: { job: string; task: string; due: string; late: boolean; critical: boolean }[];
  jobFinishes: { job: string; finish: string; daysLeft: number; openCritical: number }[];
  waiting: { title: string; waiting_for: string | null; due_date: string | null; job: string | null; owner: string | null; mine: boolean; late: boolean; dueToday: boolean }[];
  todayList: { title: string; job: string | null; due_date: string | null; late: boolean }[];
  counts: { billsToApprove: number; bidsIn: number };
};

const pick = <T,>(items: T[], seed: number) => items[Math.abs(seed) % items.length];
const hoursMin = (min: number) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m >= 45 ? `nearly ${h + 1} hours` : m >= 15 ? `about ${h} and a half hours` : `about ${h} hours`;
};
const plural = (n: number, one: string, many: string) => `${n === 1 ? "one" : n} ${n === 1 ? one : many}`;
const niceDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });

/** The plain briefing used when Claude isn't switched on. Short, factual, a little varied. */
export function templateBriefing(f: BriefingFacts): string {
  const seed = Number(f.clock.day.replace(/-/g, ""));
  const out: string[] = [];
  // A new first line each day. The morning greeting has usually just said good morning.
  const { weekday, dateText, time } = f.clock;
  const dayNumber = Math.round(Date.parse(`${f.clock.day}T12:00:00Z`) / 86400000);
  out.push(
    pick(
      [
        `It's ${weekday}, ${dateText}, and the time is ${time}. Here is what the day has planned for us.`,
        `${time} on ${weekday}, ${dateText}, sir. The particulars, such as they are.`,
        `The date is ${weekday}, ${dateText}. The time is ${time}. The rest is less settled.`,
        `Your briefing, sir, for ${weekday}, ${dateText}. It's ${time}, and I've read everything so you needn't.`,
        `${weekday}, ${dateText}, ${time}. I'll start with the sky and work down.`,
        `Right, sir. It's ${time} on ${weekday}, ${dateText}, and there are matters to discuss.`,
        `For the record, it's ${weekday}, ${dateText}, at ${time}. On to the evidence.`,
        `It's ${time}, sir. ${weekday}, ${dateText}, has begun without asking either of us.`,
        `${weekday}, ${dateText}, sir, and ${time} by my clock, which is never wrong. Shall we.`,
      ],
      dayNumber,
    ),
  );

  const w = f.weather;
  if (w) {
    const bits: string[] = [];
    if (w.now.tempF != null) {
      const feels = w.now.feelsLikeF != null && w.now.feelsLikeF <= w.now.tempF - 5 ? `, feeling like ${w.now.feelsLikeF}` : "";
      bits.push(`It's ${w.now.tempF} degrees in ${w.place}${feels}`);
    }
    if (w.today?.high != null) bits.push(`with a high of ${w.today.high}${w.today.summary ? ` and ${w.today.summary.toLowerCase()}` : ""}`);
    if (bits.length) out.push(`${bits.join(", ")}.`);
    const told = f.weatherConcerns.slice(0, 3).map((c) => c.text).join(" ");
    if (w.next24.gustMaxMph != null && w.next24.gustMaxMph >= 20 && !/Gusts/.test(told)) out.push(`Gusts up to ${w.next24.gustMaxMph} miles an hour are expected.`);
    if (w.next24.snowIn >= 1 && !/inches of snow today/.test(told)) out.push(`About ${Math.round(w.next24.snowIn)} inches of snow in the next day.`);
    const site = siteCondition(w, [], (n) => seed % n);
    if (site && (bits.length || site.fact)) out.push(site.quip);
    if (w.next24.lowF != null) out.push(`Overnight, down to ${w.next24.lowF}.`);
    const ch = w.sun.changeMin;
    const change = Math.abs(ch) < 1 ? "about the same as yesterday" : `${Math.abs(Math.round(ch))} ${Math.abs(Math.round(ch)) === 1 ? "minute" : "minutes"} ${ch > 0 ? "more" : "less"} than yesterday`;
    out.push(`You have ${hoursMin(w.sun.daylightMin)} of daylight today, ${change}.`);
  } else {
    out.push("I couldn't reach the weather service this morning.");
  }
  for (const c of f.weatherConcerns.slice(0, 3)) out.push(c.text);

  const late = f.deadlines.filter((d) => d.late);
  const soon = f.deadlines.filter((d) => !d.late);
  if (late.length) out.push(`${plural(late.length, "schedule task is", "schedule tasks are")} past due, starting with ${late[0].task} at ${late[0].job}.`);
  if (soon.length) out.push(`On the critical path this week: ${soon[0].task} at ${soon[0].job}, due ${niceDate(soon[0].due)}.`);
  const fin = f.jobFinishes[0];
  if (fin && fin.daysLeft <= 30) out.push(`${fin.job} is ${plural(fin.daysLeft, "day", "days")} from its scheduled finish${fin.openCritical ? `, with ${plural(fin.openCritical, "item", "items")} open on the critical path` : ""}.`);

  const wLate = f.waiting.filter((x) => x.late || x.dueToday);
  if (wLate.length) {
    const x = wLate[0];
    out.push(`On the waiting list, ${x.title}${x.waiting_for ? ` for ${x.waiting_for}` : ""} is ${x.late ? "late" : "due today"}${x.mine || !x.owner ? "" : `; ${x.owner} has it`}.`);
    if (wLate.length > 1) out.push(`${plural(wLate.length - 1, "other item is", "other items are")} due or late as well.`);
  }
  if (f.todayList.length) out.push(`${plural(f.todayList.length, "item is", "items are")} on today's list.`);
  if (out.length <= 4 && !late.length && !wLate.length) out.push(pick(["The jobs are quiet. A rare luxury.", "Nothing pressing on the schedule, which I'm sure won't last.", "All quiet on the job front."], seed));
  out.push(pick(["Shall we get started?", "Where would you like to begin, sir?", "Shall I bring up today's list?"], seed + 1));
  return out.join(" ");
}

/** Split a script into pieces of at most `max` characters, at sentence ends where possible. */
export function chunkForVoice(text: string, max = 400): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (let s of sentences) {
    while (s.length > max) {
      // A very long sentence: break it at the last space that fits.
      const cut = s.lastIndexOf(" ", max) > 0 ? s.lastIndexOf(" ", max) : max;
      if (cur) {
        out.push(cur);
        cur = "";
      }
      out.push(s.slice(0, cut).trim());
      s = s.slice(cut).trim();
    }
    if (!cur) cur = s;
    else if (cur.length + 1 + s.length <= max) cur = `${cur} ${s}`;
    else {
      out.push(cur);
      cur = s;
    }
  }
  if (cur) out.push(cur);
  return out;
}
