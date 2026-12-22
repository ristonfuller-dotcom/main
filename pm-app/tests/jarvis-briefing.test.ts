// Jarvis morning briefing: sun times, weather parsing, construction concerns,
// the template script, when it plays, and once-a-day across devices.
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
delete process.env.ANTHROPIC_API_KEY; // template script, no Claude

const { sunDay, daylightChange } = await import("@/lib/jarvis/sun");
const { parseWeather, span, maxMph, WASILLA } = await import("@/lib/jarvis/weather");
const { weatherConcerns } = await import("@/lib/jarvis/concerns");
const { briefingWindow, templateBriefing, alaskaClock, chunkForVoice } = await import("@/lib/jarvis/briefing-text");
const { asAdmin } = await import("@/lib/local/db");
const { todaysBriefing, markPlayed } = await import("@/lib/jarvis/briefing");

// 8 AM Alaska time on Monday, December 21, 2026 (17:00 UTC).
const MON_8AM = new Date("2026-12-21T17:00:00Z");

const raw = {
  forecast: {
    properties: {
      periods: [
        { name: "Today", startTime: "2026-12-21T06:00:00-09:00", endTime: "2026-12-21T18:00:00-09:00", isDaytime: true, temperature: 8, windSpeed: "10 to 20 mph", shortForecast: "Light Snow", probabilityOfPrecipitation: { value: 70 } },
        { name: "Tonight", startTime: "2026-12-21T18:00:00-09:00", endTime: "2026-12-22T06:00:00-09:00", isDaytime: false, temperature: -6, windSpeed: "5 mph", shortForecast: "Clear" },
        { name: "Tuesday", startTime: "2026-12-22T06:00:00-09:00", endTime: "2026-12-22T18:00:00-09:00", isDaytime: true, temperature: 14, windSpeed: "5 mph", shortForecast: "Sunny" },
        { name: "Tuesday Night", startTime: "2026-12-22T18:00:00-09:00", endTime: "2026-12-23T06:00:00-09:00", isDaytime: false, temperature: 2, windSpeed: "5 mph", shortForecast: "Clear" },
      ],
    },
  },
  hourly: {
    properties: {
      periods: [
        { name: "", startTime: "2026-12-21T08:00:00-09:00", endTime: "2026-12-21T09:00:00-09:00", isDaytime: true, temperature: 3, windSpeed: "10 mph", shortForecast: "Cloudy", probabilityOfPrecipitation: { value: 20 } },
        { name: "", startTime: "2026-12-21T13:00:00-09:00", endTime: "2026-12-21T14:00:00-09:00", isDaytime: true, temperature: 7, windSpeed: "15 mph", shortForecast: "Light Snow", probabilityOfPrecipitation: { value: 70 } },
      ],
    },
  },
  grid: {
    properties: {
      windGust: { uom: "wmoUnit:km_h-1", values: [{ validTime: "2026-12-21T21:00:00+00:00/PT6H", value: 64 }] }, // ~40 mph
      snowfallAmount: { uom: "wmoUnit:mm", values: [{ validTime: "2026-12-21T21:00:00+00:00/PT12H", value: 76.2 }] }, // 3 in
    },
  },
  readings: [{ id: "PAWS", name: "Wasilla Airport", miles: 3.4, toward: "W", at: "2026-12-21T16:56:00Z", mph: 8, gustMph: 17, from: "NE", peak3h: null, tempF: 3, feelsF: -11 }],
  alerts: { features: [{ properties: { event: "Winter Weather Advisory", headline: "Winter Weather Advisory until 6 PM", severity: "Moderate", ends: "2026-12-22T03:00:00Z" } }] },
};

describe("the sun", () => {
  it("gives Wasilla about five and a half hours of daylight at the solstice", () => {
    const d = sunDay("2026-12-21", WASILLA.lat, WASILLA.lon);
    expect(d.daylightMin).toBeGreaterThan(5 * 60);
    expect(d.daylightMin).toBeLessThan(5 * 60 + 45);
    const riseAk = d.sunrise!.toLocaleTimeString("en-US", { timeZone: "America/Anchorage", hour: "numeric" });
    expect(riseAk).toMatch(/10 AM/);
  });
  it("gains daylight in spring and loses it in fall", () => {
    expect(daylightChange("2027-03-20", WASILLA.lat, WASILLA.lon)).toBeGreaterThan(5);
    expect(daylightChange("2027-09-22", WASILLA.lat, WASILLA.lon)).toBeLessThan(-5);
  });
});

describe("weather", () => {
  it("reads the weather service's answers", () => {
    expect(span("2026-12-21T21:00:00+00:00/PT6H")[1] - span("2026-12-21T21:00:00+00:00/PT6H")[0]).toBe(6 * 3600000);
    expect(span("2026-12-21T00:00:00+00:00/P1DT2H")[1] - span("2026-12-21T00:00:00+00:00/P1DT2H")[0]).toBe(26 * 3600000);
    expect(maxMph("10 to 20 mph")).toBe(20);
    const w = parseWeather(raw, WASILLA, MON_8AM);
    expect(w.now).toMatchObject({ tempF: 3, feelsLikeF: -11, windMph: 8, gustMph: 17 });
    expect(w.today).toMatchObject({ date: "2026-12-21", high: 8, low: -6, summary: "Light Snow" });
    expect(w.next24.snowIn).toBe(3);
    expect(w.next24.gustMaxMph).toBe(40);
    expect(w.next24.lowF).toBe(-6);
    expect(w.next24.precipText).toBe("Light Snow");
    expect(w.days.map((d) => d.name)).toEqual(["Today", "Tuesday"]);
    expect(w.alerts[0].event).toBe("Winter Weather Advisory");
  });
  it("ties concerns to scheduled work", () => {
    const w = parseWeather(raw, WASILLA, MON_8AM);
    const c = weatherConcerns(w, [
      { job: "Hillside Duplex", name: "Pour footings", start_date: "2026-12-21", end_date: "2026-12-22" },
      { job: "Hillside Duplex", name: "Roof trusses", start_date: "2026-12-21", end_date: "2026-12-21" },
    ]);
    const all = c.map((x) => x.text).join(" | ");
    expect(c[0].level).toBe("warning");
    expect(all).toContain("Winter Weather Advisory");
    expect(all).toMatch(/concrete or masonry scheduled/);
    expect(all).toMatch(/Gusts to 40 miles an hour forecast today, with roofing/);
    expect(all).toMatch(/About 3 inches of snow today/);
  });
  it("stays quiet about ordinary cold when nothing is being poured", () => {
    const w = parseWeather(raw, WASILLA, MON_8AM);
    const c = weatherConcerns({ ...w, alerts: [] }, []);
    const all = c.map((x) => x.text).join(" | ");
    expect(all).not.toMatch(/cold/i); // -6 overnight is a normal Wasilla winter night
    expect(all).toMatch(/Gusts to 40/); // but strong wind and snow still count
    expect(all).toMatch(/inches of snow today/);
  });
});

describe("when the briefing plays", () => {
  it("is weekdays, 5 AM to noon, Alaska time", () => {
    expect(briefingWindow(MON_8AM)).toBe(true);
    expect(briefingWindow(new Date("2026-12-21T13:30:00Z"))).toBe(false); // 4:30 AM
    expect(briefingWindow(new Date("2026-12-21T21:00:00Z"))).toBe(false); // noon
    expect(briefingWindow(new Date("2026-12-19T18:00:00Z"))).toBe(false); // Saturday 9 AM
  });
  it("reads well without Claude", () => {
    const w = parseWeather(raw, WASILLA, MON_8AM);
    const script = templateBriefing({
      clock: alaskaClock(MON_8AM),
      name: "Riston Fuller",
      weather: w,
      weatherConcerns: [],
      calendar: null,
      deadlines: [{ job: "Hillside Duplex", task: "Framing inspection", due: "2026-12-18", late: true, critical: true }],
      jobFinishes: [{ job: "Hillside Duplex", finish: "2027-01-01", daysLeft: 11, openCritical: 3 }],
      waiting: [{ title: "Permit paperwork", waiting_for: "the borough", due_date: "2026-12-21", job: null, owner: "Alex", mine: false, late: false, dueToday: true }],
      todayList: [],
      counts: { billsToApprove: 0, bidsIn: 0 },
    });
    expect(script).toMatch(/^[^?]*Monday, December 21[^?]*8:00 AM|^[^?]*8:00 AM[^?]*Monday, December 21/);
    expect(script).not.toMatch(/good morning/i);
    expect(script).toContain("It's 3 degrees in Wasilla, feeling like -11");
    expect(script).toMatch(/daylight today/);
    expect(script).toContain("Hillside Duplex is 11 days from its scheduled finish, with 3 items open on the critical path");
    expect(script).toContain("Alex has it");
    expect(script).not.toMatch(/\$/);
    const words = script.split(/\s+/).length;
    expect(words).toBeGreaterThan(60);
    expect(words).toBeLessThan(240);
  });
});

describe("the briefing voice", () => {
  it("splits the script at sentence ends into pieces ElevenLabs will take", () => {
    const script = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} is here and it says something useful.`).join(" ");
    const parts = chunkForVoice(script, 200);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(200);
      expect(p).toMatch(/[.!?]$/);
    }
    expect(parts.join(" ")).toBe(script);
  });
  it("breaks a single very long sentence at spaces", () => {
    const long = "word ".repeat(150).trim() + ".";
    const parts = chunkForVoice(long, 100);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(100);
    expect(parts.join(" ")).toBe(long);
  });
});

describe("once a day across devices", () => {
  let owner = "";
  beforeAll(async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 })); // weather offline
    const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ('owner@example.com') returning id"));
    owner = rows[0].id;
    await asAdmin((db) => db.query("update public.profiles set role = 'owner' where id = $1", [owner]));
    const job = (await asAdmin((db) => db.query<{ id: string }>("insert into public.projects (name, status) values ('Hillside Duplex', 'active') returning id"))).rows[0].id;
    await asAdmin((db) =>
      db.query("insert into public.schedule_tasks (project_id, name, start_date, end_date) values ($1, 'Framing', '2026-12-10', '2026-12-18'), ($1, 'Drywall', '2026-12-19', '2026-12-30')", [job]),
    );
  }, 60000);

  it("is made once, kept, and stops being due once played anywhere", async () => {
    const a = await todaysBriefing(owner, { now: MON_8AM });
    expect(a.due).toBe(true);
    expect(a.facts.weather).toBeNull();
    expect(a.script).toContain("couldn't reach the weather service");
    expect(a.facts.deadlines[0]).toMatchObject({ task: "Framing", late: true });
    expect(a.script).toMatch(/past due, starting with Framing at Hillside Duplex/);
    const b = await todaysBriefing(owner, { now: MON_8AM });
    expect(b.script).toBe(a.script);
    await markPlayed(owner, false, MON_8AM);
    const c = await todaysBriefing(owner, { now: MON_8AM });
    expect(c).toMatchObject({ due: false, played: true });
  });
});
