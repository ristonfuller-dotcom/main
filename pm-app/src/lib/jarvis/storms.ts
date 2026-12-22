// Storms in the 7-day forecast, and which scheduled outdoor work they land on. Plain
// rules on the National Weather Service numbers, so "storm" always means the same thing.
import { KINDS, type ActiveTask } from "./concerns";
import type { DayOutlook, Weather } from "./weather";

export type Storm = {
  date: string; // first day, YYYY-MM-DD
  through: string; // last day
  when: string; // "today", "tomorrow", "Friday"
  daysAway: number;
  what: string; // "gusts to 55, 8 inches of snow"
  severe: boolean;
  hits: string[]; // "Harbor View: Roofing"
};

const STORM_WORDS = /blizzard|freezing rain|ice storm|heavy snow|thunderstorm|tropical storm|high wind/i;
const OUTDOOR = [KINDS.concrete, KINDS.lift, KINDS.earth, KINDS.finish];

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);

const isStorm = (d: DayOutlook) => (d.gustMaxMph ?? 0) >= 40 || d.snowIn >= 6 || STORM_WORDS.test(d.summary);

/** Storms coming in the next week; days in a row are one storm. */
export function stormsIn(w: Weather, tasks: ActiveTask[], today: string): Storm[] {
  const runs: DayOutlook[][] = [];
  for (const d of w.days) {
    if (d.date < today || !isStorm(d)) continue;
    const last = runs.at(-1)?.at(-1);
    if (last && daysBetween(last.date, d.date) === 1) runs.at(-1)!.push(d);
    else runs.push([d]);
  }
  return runs.map((days) => {
    const first = days[0];
    const gust = Math.max(...days.map((d) => d.gustMaxMph ?? 0));
    const snow = days.reduce((n, d) => n + d.snowIn, 0);
    const worded = days.find((d) => STORM_WORDS.test(d.summary));
    const what = [gust >= 40 ? `gusts to ${gust} mph` : null, snow >= 1 ? `about ${Math.round(snow)} in. of snow` : null, worded && !(snow >= 1 && /^heavy snow$/i.test(worded.summary)) ? worded.summary.toLowerCase() : null].filter(Boolean).join(", ");
    const daysAway = daysBetween(today, first.date);
    const hits = tasks.filter((t) => OUTDOOR.some((re) => re.test(t.name)) && days.some((d) => t.start_date <= d.date && t.end_date >= d.date)).map((t) => `${t.job}: ${t.name}`);
    return {
      date: first.date,
      through: days.at(-1)!.date,
      when: daysAway === 0 ? "today" : daysAway === 1 ? "tomorrow" : weekday(first.date),
      daysAway,
      what,
      severe: gust >= 55 || snow >= 12 || /blizzard|ice storm/i.test(worded?.summary ?? ""),
      hits: [...new Set(hits)],
    };
  });
}

/** Forecast shorthand, written the way it is said. */
export const spokenWeather = (what: string) => what.replace(/\bmph\b/g, "miles an hour").replace(/\b1 in\. of/g, "1 inch of").replace(/\bin\. of/g, "inches of");

export function weekday(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}
