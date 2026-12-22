// Construction weather concerns: what the forecast means for the work that's
// actually on the schedule. Plain rules a superintendent would use; Jarvis
// only raises the ones that matter, so he earns the right to speak.
import type { Weather } from "./weather";

export type Concern = { level: "watch" | "warning"; text: string; jobs?: string[] };
export type ActiveTask = { job: string; name: string; start_date: string; end_date: string };

export const KINDS = {
  concrete: /concrete|pour|footing|foundation|slab|flatwork|stem ?wall|grout|masonry|block/i,
  lift: /roof|truss|crane|sheath|siding|steel|frame|framing|metal building|erect|lift|window|gutter/i,
  earth: /excavat|site ?work|grading|grade|paving|asphalt|trench|utilit|septic|well|backfill|gravel|fill/i,
  finish: /paint|stucco|sealant|caulk|exterior finish/i,
};

/** Schedule tasks running on a day (YYYY-MM-DD). */
const on = (tasks: ActiveTask[], day: string) => tasks.filter((t) => t.start_date <= day && t.end_date >= day);
const jobsFor = (tasks: ActiveTask[], re: RegExp) => [...new Set(tasks.filter((t) => re.test(t.name)).map((t) => `${t.job}: ${t.name}`))];

/**
 * Weather concerns for today and the next couple of days, tied to scheduled work
 * where there is any. Ordered most serious first.
 */
export function weatherConcerns(w: Weather, tasks: ActiveTask[]): Concern[] {
  const out: Concern[] = [];
  for (const a of w.alerts) out.push({ level: "warning", text: `National Weather Service: ${a.headline.replace(/[.\s]+$/, "")}.` });

  const days = w.days.slice(0, 3);
  for (const [i, d] of days.entries()) {
    const when = i === 0 ? "today" : i === 1 ? "tomorrow" : d.name;
    const work = on(tasks, d.date);
    const low = i === 0 ? Math.min(d.low ?? 99, w.next24.lowF ?? 99) : (d.low ?? 99);
    // Cold: concrete and masonry need heat and blankets; below zero is hard on everything.
    const coldJobs = jobsFor(work, KINDS.concrete);
    // Plain cold is normal here in winter: without a pour, say it only for today, and only when it's properly cold.
    if ((low <= 0 || (d.high ?? 99) <= 10) && (coldJobs.length || (i === 0 && low <= -10))) {
      const jobs = coldJobs;
      out.push({
        level: jobs.length ? "warning" : "watch",
        text: jobs.length
          ? `Down to ${low <= 0 ? `${low} degrees` : `a high of ${d.high}`} ${when}, with concrete or masonry scheduled. Heat, blankets and a cure plan needed.`
          : `Hard cold ${when}, ${low} degrees. Check temporary heat fuel and keep water lines from freezing.`,
        jobs,
      });
    } else if (low > 0 && low <= 20) {
      const jobs = jobsFor(work, KINDS.concrete);
      if (jobs.length) out.push({ level: "watch", text: `Cold for a pour ${when}, ${low} degrees overnight. Cold-weather concrete practices apply.`, jobs });
    }
    // Wind: lifts, roofing, sheathing, crane picks.
    const gust = d.gustMaxMph ?? 0;
    if (gust >= 25) {
      const jobs = jobsFor(work, KINDS.lift);
      if (gust >= 35 || jobs.length)
        out.push({
          level: gust >= 35 ? "warning" : "watch",
          text: `Gusts to ${gust} miles an hour forecast ${when}${jobs.length ? ", with roofing, framing or lifts scheduled" : ""}. ${gust >= 35 ? "No crane picks or loose sheets." : "Secure materials and watch the lifts."}`,
          jobs,
        });
    }
    // Snow: plowing before crews arrive, site work and deliveries.
    const snow = i === 0 ? Math.max(d.snowIn, w.next24.snowIn) : d.snowIn;
    if (snow >= 2) {
      const jobs = jobsFor(work, KINDS.earth);
      // A little snow later in the week isn't news yet.
      if (i === 0 || snow >= 6 || jobs.length) out.push({
        level: snow >= 6 ? "warning" : "watch",
        text: `About ${Math.round(snow)} inches of snow ${when}. ${jobs.length ? "Site work is scheduled; expect delays. " : ""}Line up plowing before crews and deliveries arrive.`,
        jobs,
      });
    }
    // Freezing rain / ice.
    if (/freezing rain|freezing drizzle|sleet|\bice\b/i.test(d.summary)) out.push({ level: "warning", text: `${d.summary} ${when}. Slick roofs, ladders and roads; sand the walkways.` });
    // Thaw after cold: mud and exterior finishes.
    if ((d.high ?? 0) >= 35 && /rain/i.test(d.summary)) {
      const jobs = jobsFor(work, KINDS.finish);
      if (jobs.length) out.push({ level: "watch", text: `Rain ${when}; exterior paint or sealant is scheduled.`, jobs });
    }
  }
  // Most serious first, and say each thing once.
  const seen = new Set<string>();
  return out
    .sort((a, b) => (a.level === b.level ? 0 : a.level === "warning" ? -1 : 1))
    .filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)))
    .slice(0, 6);
}
