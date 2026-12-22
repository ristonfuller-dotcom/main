// How Jarvis introduces himself. The shape is the film butler's: a short entrance, the
// time and the weather, one oddly specific local condition, then the bad news said flatly.
// Every line here is our own, not film dialogue, and every fact comes from the app or the
// forecast. No Claude call, so these are instant and cost only the voice.
import type { Gathered } from "./gather";
import { spokenWeather, stormsIn } from "./storms";
import type { Weather } from "./weather";

export type IntroKind = "hello" | "back" | "up" | "who";
type Pick = (n: number) => number;
const random: Pick = (n) => Math.floor(Math.random() * n);

const KINDS: [IntroKind, RegExp][] = [
  ["who", /^(?:(?:please )?introduce yourself|who are you|what are you|say hello|tell (?:me|them|us|everyone) who you are)(?: please)?$/],
  ["up", /^(?:wake up|power up|boot up|start up|rise and shine|time to wake up|let's get to work|let's go to work)$/],
  ["back", /^(?:i'm back|i am back|i'm home|i am home|honey i'm home|daddy's home|i'm here|i'm in)$/],
  ["hello", /^(?:hey|hi|hello|jarvis|good afternoon|good evening|hello there|hi there)$/],
];

/** Which entrance a (tidied, lower-case) sentence calls for, or null. */
export const introKind = (q: string): IntroKind | null => KINDS.find(([, re]) => re.test(q))?.[0] ?? null;

type Part = "morning" | "afternoon" | "evening" | "late";
export const partOfDay = (hour: number): Part => (hour < 4 || hour >= 22 ? "late" : hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening");

const OPEN: Record<Exclude<IntroKind, "hello">, string[]> & { hello: Record<Part, string[]> } = {
  hello: {
    morning: ["Good morning, sir. I've been up for some time.", "Morning, sir. The coffee is your department.", "Good morning, sir. I took the liberty of worrying in advance.", "Good morning. The buildings are where we left them, as far as I know."],
    afternoon: ["Good afternoon, sir. Still at it, both of us.", "Good afternoon. I've kept your place.", "Afternoon, sir. The paperwork has been asking after you.", "Good afternoon, sir. I trust lunch was brief."],
    evening: ["Good evening, sir. The day is nearly out of excuses.", "Good evening. I see we're both working late.", "Evening, sir. I had assumed you'd gone home.", "Good evening, sir. The jobs are quieter than you are."],
    late: ["It's rather late, sir. I say that as someone who doesn't sleep.", "Still up, sir. One of us needs rest, and it isn't me.", "Good evening, or good morning. It's a close call.", "Burning the midnight oil, sir. I'll make a note of the price."],
  },
  back: ["There you are, sir. I resisted the urge to redecorate.", "Back again, sir. Nothing caught fire that I was told about.", "Good to have you back, sir. It was getting dangerously organized.", "You've returned. I'll stop talking to the spreadsheets.", "Ah, sir. I'd begun drafting my memoirs."],
  up: ["Jarvis online. I was never really off, but it sounds better.", "Up and running, sir. Hard hat optional, in my case.", "All systems awake, sir. Some of them willingly.", "Lights on, sir. Let's see what the day has done to the schedule.", "Ready when you are, sir. I've been ready for hours."],
  who: ["I'm Jarvis. I mind the jobs, the weather and the deadlines, so Mr. Fuller can ignore them in good conscience.", "Jarvis. I run the job sites on paper. The mud, I leave to others.", "I'm Jarvis, Mr. Fuller's right hand, though I'm told I don't have any.", "The name is Jarvis. I keep the schedule, the lists and, on good days, the peace."],
};

/** Said just before a status report, ahead of the threat level. */
export const ENTRANCES = [
  "Pulling it all together, sir.",
  "One moment. I do like to make an entrance.",
  "Very well, sir. From the top.",
  "All stations reporting, sir.",
  "Dimming the lights, sir. Figuratively.",
  "The view from up here, sir.",
  "Gathering the evidence, sir.",
  "Right, sir. Chin up.",
  "Your kingdom, sir, such as it is.",
  "I've rehearsed this one, sir.",
  "Everything, everywhere, briefly.",
  "Clipboard at the ready, sir.",
];

/** A line not heard in what Jarvis said lately; once all have been, any of them. */
export function freshLine(lines: string[], recent: string[], pick: Pick = random): string {
  const left = lines.filter((l) => !recent.some((r) => r.includes(l)));
  const from = left.length ? left : lines;
  return from[pick(from.length)];
}

const QUIPS = {
  wind: ["Anything not nailed down should consider its position.", "The tarps will be auditioning as sails.", "I'd carry plywood edge-on today.", "A poor day to be a porta-potty."],
  snow: ["The shovels have been promoted.", "Expect the site to look finished from a distance.", "I'd count the tools before it lands.", "The driveway will want a word."],
  bitter: ["Fresh concrete and I would both rather stay in.", "The caulk has resigned.", "Even the nails are reluctant.", "Diesel and good humor may both thicken."],
  cold: ["Excellent weather for catching up on paperwork, sir.", "The mud has at least agreed to hold still.", "Gloves, sir. I insist, having no hands to lose.", "Nothing a thermos and low expectations can't handle.", "Paint will be taking the day off."],
  mild: ["Nobody gets to blame the thermometer today.", "The mud is considering its options.", "Suspiciously reasonable, I'd call it.", "I've nothing to complain about, which is unsettling."],
  warm: ["By local standards, that's a heat wave.", "Sunscreen has entered the budget.", "The crews may be seen smiling. Don't be alarmed.", "Even I'd open a window."],
};

/** The oddly specific local condition: one fact from the forecast, and what it means on a job site. */
export function siteCondition(w: Weather | null, recent: string[] = [], pick: Pick = random): { about: "wind" | "snow" | "cold" | "mild"; fact: string; quip: string } | null {
  if (!w) return null;
  const say = (k: keyof typeof QUIPS) => freshLine(QUIPS[k], recent, pick);
  const gust = w.next24.gustMaxMph ?? 0;
  const snow = Math.round(w.next24.snowIn);
  const t = w.now.tempF;
  if (gust >= 30) return { about: "wind", fact: `Gusts to ${gust} miles an hour are expected.`, quip: say("wind") };
  if (snow >= 2) return { about: "snow", fact: `About ${snow} inches of snow are on the way.`, quip: say("snow") };
  if (t == null) return null;
  if (t <= 0) return { about: "cold", fact: "", quip: say("bitter") };
  if (t <= 32) return { about: "cold", fact: "", quip: say("cold") };
  if (t >= 55) return { about: "mild", fact: "", quip: say("warm") };
  return { about: "mild", fact: "", quip: say("mild") };
}

const s = (n: number, one: string) => `${n === 1 ? "one" : n} ${one}${n === 1 ? "" : "s"}`;

const QUIET = ["Nothing is late on the schedule. I checked twice, out of disbelief.", "Nothing is late on the schedule. Let's not tell anyone.", "The schedule has nothing late on it. I find that suspicious.", "Nothing is late, sir. I'll be brief, since there's nothing to be grim about."];

/** The news, said flatly: a storm within three days, else what's late, else nothing. */
function news(g: Gathered, recent: string[], pick: Pick): string {
  const { weather, clock, waiting } = g.facts;
  const storm = weather ? stormsIn(weather, g.active, clock.day).find((x) => x.daysAway <= 3) : undefined;
  const late = [...g.late].sort((a, b) => a.due.localeCompare(b.due));
  const waitingLate = waiting.filter((x) => x.late);
  const out: string[] = [];
  if (storm) out.push(`There is a storm ${storm.when === "today" || storm.when === "tomorrow" ? storm.when : `on ${storm.when}`}: ${spokenWeather(storm.what)}.${storm.hits.length ? ` It has chosen to land on ${storm.hits[0].replace(": ", ", ")}.` : ""}`);
  if (late.length) out.push(`${cap(s(late.length, "task"))} ${late.length === 1 ? "is" : "are"} late, ${late.length === 1 ? "namely" : "the oldest being"} ${late[0].task} at ${late[0].job}.`);
  else if (waitingLate.length) out.push(`${cap(s(waitingLate.length, "item"))} on the waiting list ${waitingLate.length === 1 ? "is" : "are"} late, starting with ${waitingLate[0].title}.`);
  return out.length ? out.join(" ") : freshLine(QUIET, recent, pick);
}
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

/** The whole introduction: entrance, time and weather, the local condition, the news. */
export function introduction(kind: IntroKind, g: Gathered, recent: string[], pick: Pick = random): string {
  const { clock, weather: w } = g.facts;
  const lines = kind === "hello" ? OPEN.hello[partOfDay(clock.hour)] : OPEN[kind];
  const out = [freshLine(lines, recent, pick)];
  if (kind === "who") out.push(`At present that means ${s(g.jobs.length, "active job")}.`);
  if (kind === "hello" || kind === "up") {
    out.push(`It's ${clock.time}${w?.now.tempF != null ? ` and ${s(w.now.tempF, "degree")} in ${w.place}` : ""}.`);
    const c = siteCondition(w, recent, pick);
    if (c) out.push([c.fact, c.quip].filter(Boolean).join(" "));
  }
  out.push(news(g, recent, pick));
  return out.join(" ");
}
