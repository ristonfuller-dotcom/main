// What Jarvis has ready before he's asked to think: a snapshot of today, the last few
// questions, the wins worth a drumroll, and the sign-offs used this week.
import "server-only";
import { asAdmin, asUser } from "@/lib/local/db";
import { todayLocal } from "@/lib/format";
import { TOOLS, type Tool } from "@/lib/mcp/tools";
import { isStatusReport } from "./brain";
import { weatherConcerns } from "./concerns";
import { gather, q } from "./gather";
import { daylight, lastSentence, shortWeather, type Win } from "./report";
import { MORNING_REST_DAYS, type MorningLine } from "./morning";
import { stormsIn } from "./storms";
import { windFacts } from "./wind";

/** One part of the snapshot is left out (and can be looked up) when it's longer than this. */
const PART_CHARS = 6000;

/** The weather, storms and what they land on. Jarvis only, read-only. */
export const WEATHER_TOOL: Tool = {
  name: "get_weather",
  title: "Weather",
  description:
    "The National Weather Service forecast where the jobs are, and the wind: measured at the nearest stations (name, distance, time) and forecast hour by hour for the site. Now, today, tomorrow and the rest of the next 7 days, active alerts, storms coming (with the scheduled outdoor work each one lands on), construction weather concerns, and daylight.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: async (_a, ctx) => {
    const g = await gather(ctx.userId);
    const w = g.facts.weather;
    const today = g.facts.clock.day;
    if (!w) return { date: today, error: "The weather service couldn't be reached." };
    return { date: today, ...shortWeather(w, today), wind: w.wind ? windFacts(w.wind) : null, alerts: w.alerts, storms: stormsIn(w, g.active, today), concerns: weatherConcerns(w, g.active), daylight: daylight(today, g.place.lat, g.place.lon) };
  },
};

const ABOUT_WEATHER = /weather|storm|snow|rain|\bwind|gust|forecast|temperature|how (?:cold|warm|hot)|degrees|daylight|freez|sunrise|sunset|\bice\b|blizzard/i;

/** The lookups most questions need, done side by side while the question is still being heard. */
export async function snapshot(ctx: { userId: string; origin: string }): Promise<string> {
  const parts: [string, Record<string, unknown>][] = [
    ["get_my_list", {}],
    ["get_needs_attention", {}],
    ["list_jobs", {}],
    ["get_schedule", { from: todayLocal(), to: todayLocal(7) }],
  ];
  const got = await Promise.all(parts.map(([name, args]) => part(TOOLS.find((t) => t.name === name), args, ctx)));
  return got.filter(Boolean).join("\n");
}

/** The forecast as a snapshot part, only when the question is about the weather. */
export async function weatherIfAsked(question: string, ctx: { userId: string; origin: string }): Promise<string> {
  return ABOUT_WEATHER.test(question) ? part(WEATHER_TOOL, {}, ctx) : "";
}

async function part(tool: Tool | undefined, args: Record<string, unknown>, ctx: { userId: string; origin: string }): Promise<string> {
  if (!tool) return "";
  try {
    const json = JSON.stringify(await tool.run(args, ctx));
    const asked = Object.keys(args).length ? ` ${JSON.stringify(args)}` : "";
    return json.length <= PART_CHARS ? `${tool.name}${asked}: ${json}` : "";
  } catch (e) {
    console.warn(`[jarvis] snapshot ${tool.name} failed`, (e as Error).message);
    return "";
  }
}

/** The last few answered questions, if recent enough to be the same conversation. */
export async function recentTalk(userId: string): Promise<{ question: string; answer: string }[]> {
  const { rows } = await asAdmin((db) =>
    db.query<{ question: string; answer: string | null; spoken: string | null }>(
      `select question, answer, spoken from public.jarvis_questions
        where user_id = $1 and status = 'answered' and how in ('voice', 'typed') and question is not null
          and asked_at > now() - interval '20 minutes'
        order by asked_at desc limit 4`,
      [userId],
    ),
  );
  return rows.reverse().map((r) => ({ question: r.question.slice(0, 300), answer: [r.spoken, r.answer].filter(Boolean).join("\n").slice(0, 900) }));
}

/** How this owner's status reports ended in the last week. */
export async function recentSignoffs(userId: string): Promise<string[]> {
  const { rows } = await asAdmin((db) =>
    db.query<{ question: string; spoken: string }>(
      `select question, spoken from public.jarvis_questions
        where user_id = $1 and status = 'answered' and spoken is not null and question ilike '%status report%'
          and asked_at > now() - interval '7 days'
        order by asked_at desc limit 60`,
      [userId],
    ),
  );
  return [...new Set(rows.filter((r) => isStatusReport(r.question)).map((r) => lastSentence(r.spoken)))];
}

/** Everything Jarvis said to this owner in the last week, so an entrance isn't used twice. */
export async function recentlySaid(userId: string): Promise<string[]> {
  const { rows } = await asAdmin((db) =>
    db.query<{ spoken: string }>("select spoken from public.jarvis_questions where user_id = $1 and spoken is not null and asked_at > now() - interval '7 days' order by asked_at desc limit 350", [userId]),
  );
  return rows.map((r) => r.spoken);
}

/** Morning lines used lately, by id, newest first. */
export async function recentGreetings(userId: string): Promise<string[]> {
  const { rows } = await asAdmin((db) =>
    db.query<{ answer: string }>(
      `select answer from public.jarvis_questions
        where user_id = $1 and question = 'Morning greeting' and answer is not null
          and asked_at > now() - $2 * interval '1 day'
        order by asked_at desc`,
      [userId, MORNING_REST_DAYS],
    ),
  );
  return rows.map((r) => r.answer);
}

/** The line already said today (Alaska), if there is one. */
export async function greetingToday(userId: string): Promise<MorningLine | null> {
  const { rows } = await asAdmin((db) =>
    db.query<MorningLine>(
      `select answer as id, spoken as text from public.jarvis_questions
        where user_id = $1 and question = 'Morning greeting' and answer is not null and spoken is not null
          and (asked_at at time zone 'America/Anchorage')::date = (now() at time zone 'America/Anchorage')::date
        order by asked_at desc limit 1`,
      [userId],
    ),
  );
  return rows[0] ?? null;
}

/** Things finished in the last three days, newest first. */
export async function recentWins(userId: string): Promise<Win[]> {
  return asUser(userId, (tx) =>
    q<Win>(
      tx,
      `select text, at::text as "when" from (
         select w.title || coalesce(' (' || p.name || ')', '') as text, w.done_at as at
           from public.waiting_items w left join public.projects p on p.id = w.project_id where w.done_at > now() - interval '3 days'
         union all
         select t.title || coalesce(' (' || p.name || ')', ''), t.done_at
           from public.todos t left join public.projects p on p.id = t.project_id where t.done_at > now() - interval '3 days'
       ) x order by at desc limit 5`,
    ),
  );
}
