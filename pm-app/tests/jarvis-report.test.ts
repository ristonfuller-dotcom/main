// The status report: threat level, storms, roll call, daylight, sign-offs; the instant
// replies; and the one-object-a-line answers the page reads.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/local/db", () => ({}));
vi.mock("@/lib/mcp/tools", () => ({ TOOLS: [], ToolInputError: class extends Error {} }));

import type { Gathered } from "@/lib/jarvis/gather";
import type { DayOutlook, Weather } from "@/lib/jarvis/weather";
import { buildReport, daylight, freshSignoff, hasSevereAlert, lastSentence, moodOf, reportLines, SIGNOFFS } from "@/lib/jarvis/report";
import { stormsIn } from "@/lib/jarvis/storms";
import { ENTRANCES, freshLine, introduction, siteCondition } from "@/lib/jarvis/intros";
import { morningLine, morningLines, suitsHour } from "@/lib/jarvis/morning";
import { quickReply } from "@/lib/jarvis/persona";
import { readEvents, type JarvisEvent } from "@/lib/jarvis/events";
import { statusReport, STATUS_SPOKEN_CHARS } from "@/lib/jarvis/status";

const TODAY = "2026-12-22";
const add = (n: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const day = (n: number, over: Partial<DayOutlook> = {}): DayOutlook => ({ date: add(n), name: `Day ${n}`, high: 20, low: 5, summary: "Cloudy", windMaxMph: 5, gustMaxMph: 10, snowIn: 0, precipPct: 10, ...over });
const weather = (days: DayOutlook[], alerts: Weather["alerts"] = []): Weather => ({
  place: "Wasilla",
  asOf: "",
  now: { tempF: 14, feelsLikeF: 9, windMph: 4, gustMph: null, text: "Cloudy" },
  today: days[0],
  next24: { snowIn: 0, gustMaxMph: 10, lowF: 5, precipStarts: null, precipText: null },
  sun: { sunrise: null, sunset: null, daylightMin: 328, changeMin: 0 },
  alerts,
  days,
});
function facts(over: { weather?: Weather | null; late?: Gathered["late"]; waiting?: { title: string; due: string }[]; active?: Gathered["active"] } = {}): Gathered {
  return {
    facts: {
      clock: { day: TODAY, weekday: "Tuesday", dateText: "December 22", time: "8:00 AM", hour: 8 },
      name: null,
      weather: over.weather === undefined ? weather([0, 1, 2, 3, 4, 5, 6].map((n) => day(n))) : over.weather,
      weatherConcerns: [],
      calendar: null,
      deadlines: [],
      jobFinishes: [],
      waiting: (over.waiting ?? []).map((w) => ({ title: w.title, waiting_for: null, due_date: w.due, job: null, owner: null, mine: true, late: true, dueToday: false })),
      todayList: [],
      counts: { billsToApprove: 0, bidsIn: 0 },
    },
    place: { name: "Wasilla", lat: 61.58, lon: -149.44 },
    jobs: ["Elm Court", "Spruce Ridge"],
    active: over.active ?? [],
    late: over.late ?? [],
  };
}

describe("storms", () => {
  it("joins stormy days in a row and names the outdoor work they hit", () => {
    const w = weather([day(0), day(1), day(2, { gustMaxMph: 48 }), day(3, { snowIn: 7 }), day(4), day(5, { summary: "Freezing Rain" })]);
    const s = stormsIn(w, [
      { job: "Elm Court", name: "Roofing", start_date: add(2), end_date: add(2) },
      { job: "Elm Court", name: "Cabinets", start_date: add(1), end_date: add(6) },
      { job: "Spruce Ridge", name: "Framing", start_date: add(4), end_date: add(4) },
    ], TODAY);
    expect(s.map((x) => [x.date, x.through, x.daysAway])).toEqual([[add(2), add(3), 2], [add(5), add(5), 5]]);
    expect(s[0]).toMatchObject({ when: "Thursday", what: "gusts to 48 mph, about 7 in. of snow", hits: ["Elm Court: Roofing"], severe: false });
    expect(s[1].hits).toEqual([]);
  });
  it("leaves ordinary winter alone", () => {
    expect(stormsIn(weather([day(0, { snowIn: 2, gustMaxMph: 25, summary: "Light Snow" })]), [], TODAY)).toEqual([]);
  });
});

describe("the report", () => {
  it("is green with nothing wrong, amber with something late, red with a storm at the door", () => {
    expect(buildReport(facts(), []).level).toBe("green");
    expect(buildReport(facts({ late: [{ job: "Elm Court", task: "Drywall", due: add(-3), critical: true }] }), []).level).toBe("amber");
    expect(buildReport(facts({ late: [{ job: "Elm Court", task: "Drywall", due: add(-20), critical: true }] }), []).level).toBe("red");
    const near = buildReport(facts({ weather: weather([day(0), day(1, { gustMaxMph: 60 })]), waiting: [{ title: "Permit", due: add(-2) }] }), []);
    // A later, smaller problem never lowers it.
    expect(near.level).toBe("red");
    expect(moodOf(near, false)).toEqual({ level: "red", storm: true });
    const far = buildReport(facts({ weather: weather([day(0), day(5, { snowIn: 9 })]) }), []);
    expect(moodOf(far, false)).toEqual({ level: "amber", storm: false });
  });

  it("goes to storm mode on a severe alert", () => {
    const w = weather([day(0)], [{ event: "High Wind Warning", headline: "High Wind Warning until noon", severity: "Severe", ends: null }]);
    const r = buildReport(facts({ weather: w }), []);
    expect(r.level).toBe("red");
    expect(moodOf(r, hasSevereAlert(w)).storm).toBe(true);
    expect(reportLines(r)).toContain("Storm watch: High Wind Warning until noon");
  });

  it("calls the roll and picks the most overdue thing", () => {
    const r = buildReport(
      facts({ late: [{ job: "Spruce Ridge", task: "Siding", due: add(-4), critical: false }], waiting: [{ title: "Water right", due: add(-9) }] }),
      [{ text: "Slab poured (Elm Court)", when: "" }],
    );
    expect(r.rollCall.map((j) => [j.job, j.call])).toEqual([["Elm Court", "go"], ["Spruce Ridge", "watch"]]);
    expect(r.mostOverdue).toEqual({ what: "Water right", job: null, daysLate: 9 });
    const lines = reportLines(r).split("\n");
    expect(lines.map((l) => l.split(":")[0])).toEqual(["Threat level", "Weather", "Week ahead", "Roll call", "Daylight", "Most overdue", "Win of the day"]);
  });

  it("still reports when the weather service is down", () => {
    const r = buildReport(facts({ weather: null }), []);
    expect(r.weather).toBeNull();
    expect(reportLines(r)).toMatch(/couldn't be reached/);
  });

  it("counts daylight back from the solstice, in the half of the year it grows", () => {
    expect(daylight("2027-01-20", 61.58, -149.44)).toMatchObject({ daysSinceSolstice: 30 });
    expect(daylight("2027-01-20", 61.58, -149.44).gainedSinceSolsticeMin).toBeGreaterThan(45);
    expect(daylight("2026-10-01", 61.58, -149.44).gainedSinceSolsticeMin).toBeNull();
  });
});

describe("sign-offs", () => {
  it("never uses one from the last week", () => {
    expect(freshSignoff("Mind the ice.", ["Carry on."])).toBe("Mind the ice.");
    expect(freshSignoff("mind the ice!", ["Mind the ice."], () => 0)).toBe(SIGNOFFS[0]);
    expect(freshSignoff("", [lastSentence(SIGNOFFS[0])], () => 0)).toBe(SIGNOFFS[1]);
  });
});

describe("saying it", () => {
  const client = (text: string) => {
    const stream = vi.fn((_req: Record<string, unknown>) => ({ finalMessage: async () => ({ stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 300, speed: "fast" }, content: [{ type: "text", text }] }) }));
    return { stream, client: { beta: { messages: { countTokens: async () => ({ input_tokens: 900 }), stream } } } as never };
  };
  it("asks Claude once, with no tools, and ends on a fresh sign-off within the minute", async () => {
    const r = buildReport(facts(), []);
    const c = client(JSON.stringify({ spoken: "Threat level green. ".repeat(80), signoff: "Mind the ice." }));
    const a = await statusReport(TODAY, r, moodOf(r, false), ["Mind the ice."], c.client);
    expect(c.stream).toHaveBeenCalledTimes(1);
    expect(c.stream.mock.calls[0][0].tools).toBeUndefined();
    expect(a.spoken.length).toBeLessThanOrEqual(STATUS_SPOKEN_CHARS);
    expect(a.spoken).not.toMatch(/Mind the ice/);
    expect(a.screen).toBe(reportLines(r));
    expect(a.mood).toEqual({ level: "green", storm: false });
  });
});

describe("instant replies", () => {
  it("answers small talk without thinking, and leaves real questions alone", () => {
    expect(quickReply("Thank you, Jarvis.", () => 0)).toEqual({ spoken: "Always, sir." });
    expect(quickReply("Jarvis, stand by", () => 0)).toEqual({ spoken: "Standing by." });
    expect(quickReply("Good morning, Jarvis")).toEqual({ spoken: "", briefing: true });
    for (const q of ["Stop the roofing on Elm Court", "Thank you note for Roland, add it", "status report", "Good morning, what's late?"]) expect(quickReply(q)).toBeNull();
  });
});

describe("answers in pieces", () => {
  it("reads each object as it arrives, even split mid-character", async () => {
    const bytes = new TextEncoder().encode('{"type":"heard","question":"14° out?"}\n{"type":"error","status":502,"error":"x"}');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b]));
        c.close();
      },
    });
    const got: JarvisEvent[] = [];
    await readEvents(body, (e) => got.push(e));
    expect(got).toEqual([{ type: "heard", question: "14° out?" }, { type: "error", status: 502, error: "x" }]);
  });
});

describe("the morning greeting", () => {
  const on = (n: number, over: Partial<Gathered["facts"]["clock"]> = {}) => {
    const g = facts();
    const d = new Date(`${add(n)}T12:00:00Z`);
    const f = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { timeZone: "UTC", ...o });
    g.facts.clock = { day: add(n), weekday: f({ weekday: "long" }), dateText: f({ month: "long", day: "numeric" }), time: "7:00 AM", hour: 7, ...over };
    g.facts.weather = weather([0, 1, 2].map((k) => day(n + k)));
    return g;
  };
  it("doesn't repeat a line for two weeks, even when every day is the same quiet day", () => {
    const used: string[] = [];
    for (let i = 0; i < 14; i++) used.unshift(morningLine(on(i), used).id);
    expect(new Set(used).size).toBe(14);
  });
  it("leads with weather worth knowing, and uses the one heard longest ago when all are used", () => {
    const g = on(0);
    g.facts.weather = weather([day(0), day(1, { gustMaxMph: 55 })]);
    expect(morningLine(g, [], () => 0).text).toBe("Good morning, Mr. Fuller. We're expecting a storm tomorrow. It didn't ring ahead, so I'm doing it.");
    const { notable, rest } = morningLines(g);
    const all = [...notable, ...rest].map((x) => x.id);
    expect(morningLine(g, all).id).toBe(all.at(-1));
  });
  it("never says good morning in the evening, and says nothing of weather it doesn't have", () => {
    const g = on(0, { hour: 18 });
    g.facts.weather = null;
    const { notable, rest } = morningLines(g);
    expect(notable).toEqual([]);
    expect(suitsHour("Good evening, sir.", 7)).toBe(false);
    expect(suitsHour("Monday, sir. I did look into alternatives.", 7)).toBe(true);
    for (const l of rest) expect(l.text).not.toMatch(/good morning|degree|daylight|snow/i);
  });
});

describe("introductions", () => {
  const first = () => 0;
  it("knows an entrance cue from a real question", () => {
    const cue = (q: string) => quickReply(q)?.intro;
    expect(["Hey Jarvis", "Jarvis, wake up.", "I'm back, Jarvis", "Jarvis, introduce yourself", "Good evening, Jarvis"].map(cue)).toEqual(["hello", "up", "back", "who", "hello"]);
    for (const q of ["I'm back on Elm Court Monday, move the roofing", "Who are you waiting on?", "Hello, what's late?"]) expect(quickReply(q)).toBeNull();
  });
  it("gives time, weather, the local condition, then the bad news, from the facts", () => {
    const g = facts({
      weather: { ...weather([day(0), day(2, { gustMaxMph: 50, snowIn: 8, summary: "Heavy Snow" })]) },
      late: [{ job: "Elm Court", task: "Drywall", due: add(-3), critical: true }, { job: "Spruce Ridge", task: "Siding", due: add(-9), critical: false }],
      active: [{ job: "Elm Court", name: "Roofing", start_date: add(2), end_date: add(2) }],
    });
    expect(introduction("up", g, [], first)).toBe(
      "Jarvis online. I was never really off, but it sounds better. It's 8:00 AM and 14 degrees in Wasilla. Excellent weather for catching up on paperwork, sir. There is a storm on Thursday: gusts to 50 miles an hour, about 8 inches of snow. It has chosen to land on Elm Court, Roofing. 2 tasks are late, the oldest being Siding at Spruce Ridge.",
    );
    expect(introduction("who", facts(), [], first)).toMatch(/2 active jobs\. Nothing is late on the schedule/);
  });
  it("claims nothing about the weather when it can't be reached", () => {
    expect(siteCondition(null)).toBeNull();
    expect(introduction("hello", facts({ weather: null }), [], first)).not.toMatch(/degree|storm/);
  });
  it("doesn't repeat an entrance used this week", () => {
    expect(freshLine(ENTRANCES, [`${ENTRANCES[0]} Threat level green.`], first)).toBe(ENTRANCES[1]);
    expect(ENTRANCES).toContain(freshLine(ENTRANCES, [...ENTRANCES], first));
  });
  it("puts the entrance ahead of the threat level, inside the minute", async () => {
    const r = buildReport(facts(), []);
    const stream = () => ({ finalMessage: async () => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify({ spoken: "Threat level green. ".repeat(80), signoff: "Mind the ice." }) }] }) });
    const a = await statusReport(TODAY, r, moodOf(r, false), [], { beta: { messages: { countTokens: async () => ({ input_tokens: 900 }), stream } } } as never, ENTRANCES[0]);
    expect(a.spoken.startsWith(`${ENTRANCES[0]} Threat level green.`)).toBe(true);
    expect(a.spoken.length).toBeLessThanOrEqual(STATUS_SPOKEN_CHARS);
  });
});
