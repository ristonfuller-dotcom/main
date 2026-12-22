// The morning greeting: a different line every day, tied to the real day. Every line is
// ours, and every fact in one comes from the app or the forecast. Lines are remembered by
// id, not wording, so a new number in an old joke still counts as the old joke.
import { mrName } from "@/lib/greeting";
import type { Gathered } from "./gather";
import { partOfDay } from "./intros";
import { stormsIn } from "./storms";

export type MorningLine = { id: string; text: string };
/** A line isn't used again for this many days, as long as there's another that fits. */
export const MORNING_REST_DAYS = 30;

const n = (x: number, one: string, many = `${one}s`) => `${x === 1 ? "one" : x} ${x === 1 ? one : many}`;
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

/** Every line that is true today: the weather worth mentioning first, then the rest. */
export function morningLines(g: Gathered): { notable: MorningLine[]; rest: MorningLine[] } {
  const { clock, weather: w, todayList, waiting, jobFinishes, deadlines, name } = g.facts;
  const part = partOfDay(clock.hour);
  const hi = `Good ${part === "late" ? "evening" : part}`;
  const mr = mrName(name);
  const notable: MorningLine[] = [];
  const rest: MorningLine[] = [];
  const add = (to: MorningLine[], id: string, text: string) => to.push({ id, text });

  if (w) {
    const storm = stormsIn(w, g.active, clock.day)[0];
    const snow = Math.round(w.next24.snowIn);
    const gust = w.next24.gustMaxMph ?? 0;
    const t = w.now.tempF;
    if (storm && storm.daysAway <= 2) {
      const when = storm.daysAway <= 1 ? storm.when : `on ${storm.when}`;
      add(notable, "storm-guest", `${hi}, ${mr}. We're expecting a storm ${when}. It didn't ring ahead, so I'm doing it.`);
      add(notable, "storm-tarps", `${hi}, sir. There's a storm due ${when}. I'd have a word with the tarps.`);
      add(notable, "storm-opinion", `${mr}, ${hi.toLowerCase()}. The sky has plans ${when}, and it hasn't consulted the schedule.`);
    }
    if (snow >= 2) {
      add(notable, "snow-shovel", `${hi}, ${mr}. ${cap(n(snow, "inch", "inches"))} of snow in the next day. I nominate someone else to shovel.`);
      add(notable, "snow-tidy", `${hi}, sir. About ${n(snow, "inch", "inches")} of snow coming. The job sites will finally look tidy.`);
      add(notable, "snow-lumber", `Snow today, sir, about ${n(snow, "inch", "inches")}. Whatever was left lying about will shortly be a surprise.`);
    }
    if (gust >= 30) {
      add(notable, "wind-hat", `${hi}, ${mr}. Gusts to ${gust} are forecast today. Do hold on to your hat, and any loose plywood.`);
      add(notable, "wind-neighbors", `${hi}, sir. Gusts to ${gust} miles an hour are forecast. Our insulation may be visiting the neighbors.`);
    }
    if (t != null && t <= 0) {
      add(notable, "cold-zero", `${hi}, ${mr}. It's ${n(t, "degree")} outside. I'm told one gets used to it. I'm told that indoors.`);
      add(notable, "cold-truck", `${hi}, sir. ${cap(n(t, "degree"))}. I'd start the truck now and apologize to it later.`);
      add(notable, "cold-concrete", `${mr}, it's ${n(t, "degree")}. Today is not a day to ask anything of concrete.`);
    } else if (t != null) {
      add(rest, "temp-plain", `${hi}, ${mr}. It's ${n(t, "degree")} in ${w.place}. I've already formed an opinion, but I'll let you go first.`);
      add(rest, "temp-coat", t <= 32 ? `${hi}, sir. ${cap(n(t, "degree"))} outside. A coat would be the conservative position.` : `${hi}, sir. ${cap(n(t, "degree"))} outside. The coat is negotiable.`);
      add(rest, "temp-indoors", `${n(t, "degree").replace(/^./, (c) => c.toUpperCase())} out there, sir. It's always room temperature in here, not that I'd gloat.`);
    }
    const mins = Math.round(w.sun.daylightMin);
    const light = `${n(Math.floor(mins / 60), "hour")} and ${n(mins % 60, "minute")}`;
    if (mins <= 8 * 60) {
      add(rest, "light-ration", `${hi}, ${mr}. The sun has allotted us ${light} today. I suggest we spend it well.`);
      add(rest, "light-brief", `${hi}, sir. ${cap(light)} of daylight. The sun is keeping banker's hours.`);
    } else if (mins >= 17 * 60) {
      add(rest, "light-long", `${hi}, ${mr}. ${cap(light)} of daylight today. "We ran out of light" won't be available as an excuse.`);
    }
    const change = Math.round(w.sun.changeMin);
    if (change >= 1) add(rest, "light-gain", `${hi}, sir. We have ${n(change, "more minute", "more minutes")} of daylight than yesterday. Try not to spend it all in one place.`);
    if (change <= -1) add(rest, "light-loss", `${hi}, sir. The day is ${n(-change, "minute")} shorter than yesterday. The to-do list, regrettably, is not.`);
  }

  const late = [...g.late].sort((a, b) => a.due.localeCompare(b.due));
  if (late.length) {
    add(rest, "late-count", `${hi}, ${mr}. ${cap(n(late.length, "task is", "tasks are"))} running late. I mention it only because they won't.`);
    add(rest, "late-name", `${hi}, sir. ${late[0].task} at ${late[0].job} is still late. I've tried staring at it.`);
  } else if (g.jobs.length) {
    add(rest, "late-none", `${hi}, ${mr}. Nothing on the schedule is late. I'm choosing to enjoy it quietly.`);
  }
  if (todayList.length) {
    add(rest, "list-count", `${hi}, sir. ${cap(n(todayList.length, "item"))} on today's list. It has been waiting up for you.`);
    add(rest, "list-first", `${hi}, ${mr}. First on today's list is this: ${todayList[0].title}. I'd get it before it gets you.`);
  } else add(rest, "list-empty", `${hi}, ${mr}. Today's list is empty. I give it an hour.`);
  const dueToday = waiting.filter((x) => x.dueToday);
  if (dueToday.length) add(rest, "waiting-today", `${hi}, sir. ${dueToday[0].title} is due today. I shall be watching the door.`);
  const fin = jobFinishes[0];
  if (fin && fin.daysLeft > 0 && fin.daysLeft <= 30) add(rest, "finish", `${hi}, ${mr}. ${fin.job} is ${n(fin.daysLeft, "day")} from its scheduled finish. Do act surprised when we make it.`);
  const soon = deadlines.find((d) => !d.late);
  if (soon) add(rest, "critical", `${hi}, sir. ${soon.task} at ${soon.job} is the one to watch this week. Everything else is leaning on it.`);
  if (g.jobs.length > 1) add(rest, "jobs", `${hi}, ${mr}. ${cap(n(g.jobs.length, "job"))} under way, and only one of you. I'd say the odds are fair.`);

  const DAY: Record<string, [string, string]> = {
    Monday: ["Monday, sir. I did look into alternatives.", `${hi}, ${mr}. It's Monday. The week is undefeated so far, and so are we.`],
    Tuesday: ["Tuesday, sir. Monday's understudy.", `${hi}, ${mr}. Tuesday. All of the work, none of the sympathy.`],
    Wednesday: ["Wednesday, sir. Halfway up the ladder is no place to look down.", `${hi}, ${mr}. Wednesday already. The week is framed. Now for the finish work.`],
    Thursday: ["Thursday, sir. Close enough to Friday to be dangerous.", `${hi}, ${mr}. It's Thursday, when next week's problems start introducing themselves.`],
    Friday: ["Friday, sir. Do try to leave something standing for Monday.", `${hi}, ${mr}. Friday. I'd be wary of anyone promising it by end of day.`],
    Saturday: ["Saturday, sir. I admire the commitment, if not the judgment.", `${hi}, ${mr}. It's Saturday. One of us could have slept in.`],
    Sunday: ["Sunday, sir. Even the lumber is resting.", `${hi}, ${mr}. It's Sunday. I'll keep my voice down.`],
  };
  (DAY[clock.weekday] ?? []).forEach((text, i) => add(rest, `day-${clock.weekday}-${i}`, text));
  add(rest, "date", `${hi}, ${mr}. It's ${clock.dateText}, and as far as I can tell it has never been tried before.`);
  return { notable, rest };
}

/** Whether a line said earlier today still suits the hour: no "good evening" at breakfast. */
export function suitsHour(text: string, hour: number): boolean {
  const said = /good (morning|afternoon|evening)/i.exec(text)?.[1].toLowerCase();
  const part = partOfDay(hour);
  return !said || said === (part === "late" ? "evening" : part);
}

/** Today's line: weather worth mentioning if there is any, and never one used lately while another fits. */
export function morningLine(g: Gathered, usedIds: string[], pick: (n: number) => number = (k) => Math.floor(Math.random() * k)): MorningLine {
  const { notable, rest } = morningLines(g);
  const used = new Set(usedIds);
  const fresh = (l: MorningLine[]) => l.filter((x) => !used.has(x.id));
  const all = [...notable, ...rest];
  // usedIds is newest first: with nothing fresh left, the one heard longest ago.
  const from = [fresh(notable), fresh(rest)].find((l) => l.length) ?? [[...all].sort((a, b) => usedIds.indexOf(b.id) - usedIds.indexOf(a.id))[0]];
  return from[pick(from.length)];
}
