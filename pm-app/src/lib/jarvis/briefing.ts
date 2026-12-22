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
import { gatherFacts, q } from "./gather";
import { MODEL, costOf } from "./brain";
import { claimQuestion, finishQuestion } from "./limits";
import { alaskaClock, briefingWindow, templateBriefing, type BriefingFacts } from "./briefing-text";

export { gatherFacts };

export type Briefing = { day: string; script: string; facts: BriefingFacts; played: boolean; due: boolean };

const WRITER = `You write the spoken morning briefing for JARVIS, the executive assistant inside a construction company's job software (MARS Investments LLC, Alaska). The owner is Mr. Fuller; address him as "sir", sparingly.
Voice: composed, understated British professionalism, occasionally dry wit. No enthusiasm, compliments or corporate jargon.

Write ONLY the words to be spoken. No headings, lists, markdown or emoji. 130 to 200 words (45 to 90 seconds), never more than 1,300 characters. Say numbers, times and dates the way a person would.
Follow this order, skipping any part with nothing to say rather than padding it:
1. Your entrance, with the day and date and the time in it. He has just been told good morning, so don't say it again. Brisk and composed, as if you have been up for hours. Build it on something true of today in particular (the weather, the daylight, the weekday, what is due), with at most one dry phrase. It must not resemble any of the recent openings listed, in wording or in shape.
2. Weather where he is: current temperature (and feels-like if much colder), today's high, wind or gusts if notable, snow, overnight low, daylight (hours of daylight and gained or lost). Then one oddly specific local condition, taken from the facts given, and what it means on a building site: a dry remark of a few words, said as flatly as a tide table.
3. Construction weather concerns, only the ones given, tied to the jobs named.
4. Meetings: the calendar is not connected yet. Skip this part entirely unless calendar data is given.
5. Critical deadlines: late tasks first, then critical-path tasks due this week, and any job finishing soon.
6. Outstanding commitments: the "waiting on" items, late or due today first. Say who has it when it isn't him.
7. Recommended priorities: at most three, chosen by judgment from the above.
8. End with one short closing question.

Rules: use only the facts given; never invent meetings, weather, people, dates or status. No dollar amounts, bills, bids or money talk at all; money stays on screen. Write your own lines, never film quotes. Vary the wording from day to day; don't start every sentence the same way. If a fact list is empty, don't mention it.`;

const brainOn = () => Boolean(process.env.ANTHROPIC_API_KEY) && process.env.PM_LOCAL === "1";

/**
 * Claude writes the day's script; the template is the fallback (no key, the daily
 * The writer prompt keeps money out of the briefing (the owner's V1 spec); Ask Jarvis may speak figures.
 * The money rule is applied in code afterwards, whoever wrote it.
 */
export async function writeScript(facts: BriefingFacts, userId?: string, recentOpenings: string[] = []): Promise<string> {
  if (!brainOn() || !userId) return templateBriefing(facts);
  const claim = await claimQuestion(userId, "briefing");
  if (!claim.ok) return templateBriefing(facts);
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
      messages: [{ role: "user", content: `Today's facts as JSON (times are Alaska time):\n\n${JSON.stringify(facts)}\n\nRecent openings, not to be reused:\n${recentOpenings.map((s) => `- ${s}`).join("\n") || "(none)"}` }],
    });
    cost = costOf(res.usage);
    const text = res.stop_reason === "refusal" ? "" : res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join(" ")
      .trim();
    const script = text || templateBriefing(facts);
    await finishQuestion(claim.id, { question: "Morning briefing", answer: script, tools: [], status: "answered", costCents: cost, ms: Date.now() - started });
    return script;
  } catch (e) {
    console.error("[briefing] script failed, using template", e);
    await finishQuestion(claim.id, { question: "Morning briefing", status: "failed", error: String((e as Error)?.message ?? e), costCents: cost, ms: Date.now() - started });
    return templateBriefing(facts);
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
  const before = await asUser(userId, (tx) => q<{ script: string }>(tx, "select script from public.jarvis_briefings where user_id = auth.uid() and day < $1 order by day desc limit 7", [day]));
  const script = await writeScript(facts, userId, before.map((b) => b.script.slice(0, 200)));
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
