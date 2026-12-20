// Jarvis morning briefing: gathers today's facts (weather, deadlines, what we're
// waiting on, today's list), and has Claude write a 45-90 second spoken script
// in his voice, worded fresh each day. Without an Anthropic key it falls back
// to a plain template, so it still works. Money stays out unless asked.
//
// Plays automatically on the first open of a workday (Mon-Fri) between 5 AM
// and noon Alaska time, once per day across devices.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { asUser } from "@/lib/local/db";
import { criticalPath } from "@/lib/schedule";
import { getWeather, WASILLA, type Place, type Weather } from "./weather";
import { weatherConcerns, type ActiveTask, type Concern } from "./concerns";
import { MODEL, costOf } from "./brain";
import { claimQuestion, finishQuestion } from "./limits";
import { speakableAnswer } from "./money";
import { alaskaClock, briefingWindow, templateBriefing, type BriefingFacts } from "./briefing-text";

export type Briefing = { day: string; script: string; facts: BriefingFacts; played: boolean; due: boolean };

type Tx = Parameters<Parameters<typeof asUser>[1]>[0];
async function q<T>(tx: Tx, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query<T>(sql, params)).rows;
}

const ACTIVE = "('signed','active','punch_list')";

/** Everything the briefing talks about, read as the owner. */
export async function gatherFacts(userId: string, now: Date = new Date()): Promise<BriefingFacts> {
  const clock = alaskaClock(now);
  const today = clock.day;
  const in7 = new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);

  const data = await asUser(userId, async (tx) => {
    const settings = (await q<{ weather_place: string; weather_lat: number; weather_lon: number; name: string }>(tx, "select weather_place, weather_lat, weather_lon, name from public.company_settings limit 1"))[0];
    const me = (await q<{ full_name: string | null }>(tx, "select full_name from public.profiles where id = auth.uid()"))[0];
    const jobs = await q<{ id: string; number: number; name: string }>(tx, `select id, number, name from public.projects where status in ${ACTIVE} order by name`);
    const ids = jobs.map((j) => j.id);
    const tasks = ids.length
      ? await q<{ id: string; project_id: string; name: string; start_date: string | null; end_date: string | null; after_task_id: string | null; status: string }>(
          tx,
          "select id, project_id, name, start_date::text, end_date::text, after_task_id, status::text from public.schedule_tasks where project_id = any($1::uuid[])",
          [ids],
        )
      : [];
    const waiting = await q<{ title: string; waiting_for: string | null; due_date: string | null; job: string | null; owner: string | null; mine: boolean }>(
      tx,
      `select w.title, w.waiting_for, w.due_date::text as due_date, j.name as job,
              coalesce(nullif(p.full_name, ''), p.email) as owner, w.owner_id = auth.uid() as mine
         from public.waiting_items w
         left join public.projects j on j.id = w.project_id
         left join public.profiles p on p.id = w.owner_id
        where w.done_at is null
        order by w.due_date nulls last limit 30`,
    );
    const list = await q<{ title: string; job: string | null; due_date: string | null; planned_for: string | null }>(
      tx,
      `select t.title, p.name as job, t.due_date::text as due_date, t.planned_for::text as planned_for
         from public.todos t left join public.projects p on p.id = t.project_id
        where t.done_at is null and t.assigned_sub_id is null
          and (t.planned_for <= $1::date or t.due_date <= $1::date)
        order by coalesce(t.due_date, t.planned_for) limit 15`,
      [today],
    );
    const bills = (await q<{ n: number }>(tx, "select count(*)::int as n from public.sub_invoices where status = 'submitted'"))[0]?.n ?? 0;
    const bids = (await q<{ n: number }>(tx, "select count(*)::int as n from public.sub_bids where status = 'submitted'"))[0]?.n ?? 0;
    return { settings, me, jobs, tasks, waiting, list, bills, bids };
  });

  // Deadlines: late tasks, and critical-path tasks finishing within a week; each job's finish date.
  const deadlines: BriefingFacts["deadlines"] = [];
  const finishes: BriefingFacts["jobFinishes"] = [];
  const active: ActiveTask[] = [];
  for (const job of data.jobs) {
    const jt = data.tasks.filter((t) => t.project_id === job.id);
    const path = criticalPath(jt);
    if (path.finish) {
      const finish = path.finish;
      const daysLeft = Math.round((Date.parse(finish) - Date.parse(today)) / 86400000);
      const openCritical = jt.filter((t) => path.critical.has(t.id) && t.status !== "done").length;
      if (daysLeft >= 0) finishes.push({ job: job.name, finish, daysLeft, openCritical });
    }
    for (const t of jt) {
      if (t.status === "done" || !t.end_date || !t.start_date) continue;
      if (t.start_date <= in7 && t.end_date >= today) active.push({ job: job.name, name: t.name, start_date: t.start_date, end_date: t.end_date });
      const late = t.end_date < today;
      const soonCritical = path.critical.has(t.id) && t.end_date <= in7;
      if (late || soonCritical) deadlines.push({ job: job.name, task: t.name, due: t.end_date, late, critical: path.critical.has(t.id) });
    }
  }
  deadlines.sort((a, b) => Number(b.late) - Number(a.late) || a.due.localeCompare(b.due));

  const s = data.settings;
  const place: Place = s ? { name: s.weather_place || WASILLA.name, lat: Number(s.weather_lat), lon: Number(s.weather_lon) } : WASILLA;
  let weather: Weather | null = null;
  let concerns: Concern[] = [];
  try {
    weather = await getWeather(place);
    concerns = weatherConcerns(weather, active);
  } catch (e) {
    console.warn("[briefing] weather unavailable", (e as Error).message);
  }

  return {
    clock,
    name: data.me?.full_name ?? null,
    weather,
    weatherConcerns: concerns,
    calendar: null, // no calendar connected yet
    deadlines: deadlines.slice(0, 8),
    jobFinishes: finishes.sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 5),
    waiting: data.waiting.map((w) => ({ ...w, late: !!w.due_date && w.due_date < today, dueToday: w.due_date === today })).slice(0, 10),
    todayList: data.list.map((t) => ({ ...t, late: !!(t.due_date && t.due_date < today) })),
    counts: { billsToApprove: data.bills, bidsIn: data.bids },
  };
}

const WRITER = `You write the spoken morning briefing for JARVIS, the executive assistant inside a construction company's job software (MARS Investments LLC, Alaska). The owner is Mr. Fuller; address him as "sir", sparingly.
Voice: composed, understated British professionalism, occasionally dry wit. No enthusiasm, compliments or corporate jargon.

Write ONLY the words to be spoken. No headings, lists, markdown or emoji. 130 to 200 words (45 to 90 seconds), never more than 1,300 characters. Say numbers, times and dates the way a person would.
Follow this order, skipping any part with nothing to say rather than padding it:
1. Greeting for the time of day, the day and date, and the time.
2. Weather where he is: current temperature (and feels-like if much colder), today's high, wind or gusts if notable, snow, overnight low, daylight (hours of daylight and gained or lost).
3. Construction weather concerns, only the ones given, tied to the jobs named.
4. Meetings: the calendar is not connected yet. Skip this part entirely unless calendar data is given.
5. Critical deadlines: late tasks first, then critical-path tasks due this week, and any job finishing soon.
6. Outstanding commitments: the "waiting on" items, late or due today first. Say who has it when it isn't him.
7. Recommended priorities: at most three, chosen by judgment from the above.
8. End with one short closing question.

Rules: use only the facts given; never invent meetings, weather, people, dates or status. No dollar amounts, bills, bids or money talk at all; money stays on screen. Vary the wording from day to day; don't start every sentence the same way. If a fact list is empty, don't mention it.`;

const brainOn = () => Boolean(process.env.ANTHROPIC_API_KEY) && process.env.PM_LOCAL === "1";

/**
 * Claude writes the day's script; the template is the fallback (no key, the daily
 * limit or monthly cap reached, or an error). Counted against Jarvis's limits like a question.
 * The money rule is applied in code afterwards, whoever wrote it.
 */
export async function writeScript(facts: BriefingFacts, userId?: string): Promise<string> {
  const safe = (t: string) => speakableAnswer(t, "");
  if (!brainOn() || !userId) return safe(templateBriefing(facts));
  const claim = await claimQuestion(userId, "briefing");
  if (!claim.ok) return safe(templateBriefing(facts));
  const started = Date.now();
  let cost = 0;
  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: process.env.JARVIS_MODEL?.trim() || MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      system: WRITER,
      messages: [{ role: "user", content: `Today's facts as JSON (times are Alaska time):\n\n${JSON.stringify(facts)}` }],
    });
    cost = costOf(res.usage);
    const text = res.stop_reason === "refusal" ? "" : res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join(" ")
      .trim();
    const script = safe(text || templateBriefing(facts));
    await finishQuestion(claim.id, { question: "Morning briefing", answer: script, tools: [], status: "answered", costCents: cost, ms: Date.now() - started });
    return script;
  } catch (e) {
    console.error("[briefing] script failed, using template", e);
    await finishQuestion(claim.id, { question: "Morning briefing", status: "failed", error: String((e as Error)?.message ?? e), costCents: cost, ms: Date.now() - started });
    return safe(templateBriefing(facts));
  }
}

/** Today's briefing (made once, then kept), and whether it should play now. */
export async function todaysBriefing(userId: string, opts: { fresh?: boolean; now?: Date } = {}): Promise<Briefing> {
  const now = opts.now ?? new Date();
  const { day } = alaskaClock(now);
  const saved = await asUser(userId, async (tx) => (await q<{ script: string; facts: BriefingFacts; played_at: string | null }>(tx, "select script, facts, played_at from public.jarvis_briefings where user_id = auth.uid() and day = $1", [day]))[0]);
  const on = await asUser(userId, async (tx) => (await q<{ briefing_on: boolean }>(tx, "select briefing_on from public.company_settings limit 1"))[0]?.briefing_on ?? true);
  const due = on && briefingWindow(now) && !saved?.played_at;
  if (saved && !opts.fresh) return { day, script: saved.script, facts: saved.facts, played: !!saved.played_at, due };
  const facts = await gatherFacts(userId, now);
  const script = await writeScript(facts, userId);
  await asUser(userId, (tx) =>
    tx.query(
      `insert into public.jarvis_briefings (user_id, day, script, facts) values (auth.uid(), $1, $2, $3::jsonb)
       on conflict (user_id, day) do update set script = excluded.script, facts = excluded.facts`,
      [day, script, JSON.stringify(facts)],
    ),
  );
  return { day, script, facts, played: !!saved?.played_at, due };
}

/** Mark today's briefing as played (or skipped), so no other device plays it. */
export async function markPlayed(userId: string, skipped: boolean, now: Date = new Date()): Promise<void> {
  const { day } = alaskaClock(now);
  await asUser(userId, (tx) =>
    tx.query("update public.jarvis_briefings set played_at = coalesce(played_at, now()), skipped = skipped or $2 where user_id = auth.uid() and day = $1", [day, skipped]),
  );
}
