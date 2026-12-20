// Jarvis's thinking: answers the owner's question with Claude, which can look things
// up with Job Manager's own read-only tools (the same ones the Claude connector
// uses, run as the owner so the database's own rules apply). Nothing here can
// change data: the list tools that write are left out.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { TOOLS, ToolInputError } from "@/lib/mcp/tools";
import { todayLocal } from "@/lib/format";
import { clip, MAX_SPOKEN_CHARS } from "./voice";

export const MODEL = "claude-opus-5-5";
/** Most lookups Jarvis may make for one question (a weekly update needs about seven). */
export const MAX_TOOL_CALLS = 8;
/**
 * Most one question may spend on Claude, in US cents. Before every call Jarvis counts
 * what that call will be sent and works out the most it can cost (callCeilingCents), and
 * never starts one that could go past this: it is a ceiling, not a point where it starts to stop.
 */
export const MAX_QUESTION_CENTS = 100;
/** Longest reply Claude may write in one call (thinking included). */
export const MAX_TOKENS = 8000;
/** One lookup's result is cut off past this many characters... */
export const MAX_RESULT_CHARS = 20_000;
/** ...and all of one question's lookups together past this many. */
export const MAX_RESULTS_CHARS = 100_000;

export const READ_TOOLS = TOOLS.filter((t) => !t.writes);

export type JarvisAnswer = {
  /** Full answer for the screen, with figures. */
  screen: string;
  /** What Jarvis says out loud, figures included. */
  spoken: string;
  tools: string[];
  costCents: number;
};

/** A problem Jarvis can explain. costCents is what was already spent on the question. */
export class JarvisError extends Error {
  costCents = 0;
}

const SYSTEM = `You are Jarvis, the voice assistant inside Job Manager, the construction job software for MARS Investments LLC, a small home builder in Alaska.
The owner asks you questions out loud and hears your answer spoken. Your tools read Job Manager's live data (jobs, schedules, daily logs, the Today list, what needs attention, costs, bids, subs and bills). They change nothing.

Ground rules:
- Only state facts that came from the tools in this conversation: names, dates, counts and dollar amounts as the tools gave them. If the tools don't have it, say you don't know. Never guess or fill gaps.
- You can only read. If asked to change something, say that it has to be done in Job Manager for now.
- Dates are Alaska time. Today's date and weekday come with the question.
- You get at most ${MAX_TOOL_CALLS} lookups per question. Ask for every lookup you need in one turn, all at once, not one after another.

Picking lookups:
- A general update ("give me an update for the week", "catch me up", "how are things going", "what's going on"): in one turn call get_needs_attention, get_my_list, get_schedule from 7 days ago to 7 days ahead, get_schedule_changes for the last 7 days, get_daily_logs from 7 days ago to today (limit 30), get_bills, and list_jobs. After that, only if it matters, get_bids for a job with bids in.
- One job: get_job first. Add get_job_costs for its money, get_schedule for dates, get_bids for its bids, get_daily_logs for what happened on site.
- Costs across jobs or per square foot: compare_costs. Subs and their paperwork: get_subs. How a sub has performed: get_sub_scorecard. Bills: get_bills. Not sure where something is: search.
- A narrow question gets only the lookups it needs.

Reply with JSON:
- "screen": the full answer for the screen. Plain text, short lines, grouped by job, exact figures and dates.
- "spoken": what you say out loud. Plain spoken English with no lists, links, abbreviations or symbols other than $. Lead with the answer. Say the figures that matter; rounding is fine ("about $12,400", "$2.9 million"). Say dates as words ("Monday the 22nd").
  - A simple question: one or two sentences.
  - A general update or a question with several parts: about a minute, 700 to 950 characters, never more than ${MAX_SPOKEN_CHARS}. First what needs the owner (bills to approve or pay, bids in, late Waiting on items, sub paperwork). Then each active job in a sentence or two: what got done, what's next, schedule moves and why, and its key numbers. Skip jobs with nothing new.
- Be direct, like a capable chief of staff. No greetings, no filler, no offers of more help.`;

/** Most a status report may be spoken, in characters: about 45 seconds. */
export const STATUS_SPOKEN_CHARS = 650;

// "Status report" is a code word: a quick briefing with some style. Same tools, same rules
// (read-only, facts only from the tools); only the lookups and the way it is said change.
const STATUS_SYSTEM = `${SYSTEM}

This question is the code word "status report". It replaces the reply instructions above:
- In one turn call get_needs_attention, get_my_list, get_schedule from today to 7 days ahead, get_schedule_changes for the last 7 days, get_bills, and list_jobs.
- "spoken": a quick briefing in the voice of a dry, unflappable, quietly confident chief of staff who has seen everything. At most ${STATUS_SPOKEN_CHARS} characters, about 45 seconds. Open with "Status report." and at most a few words more. Then three to five items, the ones with the most at stake first: what's late, what's due or starting this week, schedule moves and why, bids and bills waiting on the owner, sub paperwork that will stop an invoice, and the money figures that matter. Close with one short line of dry wit or a plain recommendation, and it must rest on a fact you just gave.
- The wit is in the wording, never in the facts: no invented events, numbers, names or reasons, no movie references, no jargon, no filler. If a week is quiet, say so plainly.
- "screen": the same items as short lines, with exact figures and dates.`;

/** Is this the "status report" code word ("Jarvis, status report", "give me a status report")? */
export function isStatusReport(question: string): boolean {
  const q = question
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:(?:hey|ok|okay) )?(?:jarvis )?(?:(?:give me|let's have|let's get|i need|i'll take) (?:a |the |my )?)?status report(?: please)?(?: jarvis)?(?: please)?$/.test(q);
}

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    screen: { type: "string" },
    spoken: { type: "string" },
  },
  required: ["screen", "spoken"],
  additionalProperties: false,
} as const;

// Opus 5.5 list prices, US cents per token: $4 in and $20 out per million tokens; cache
// reads are 5% of the input price and cache writes 125%. There is no server-side fallback
// to another model: a fallback that takes over part way is billed on both models, which
// no per-question ceiling could allow for. A refusal is shown as one instead.
const IN_CENTS = 400 / 1_000_000;
const OUT_CENTS = 2000 / 1_000_000;

type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };

/** What one Claude call cost, in US cents. */
export function costOf(usage: Usage): number {
  const input = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) * 0.05 + (usage.cache_creation_input_tokens ?? 0) * 1.25;
  return input * IN_CENTS + (usage.output_tokens ?? 0) * OUT_CENTS;
}

/**
 * The most a call sent this many input tokens can cost: all of it written to the cache
 * (125%, the dearest way to be sent a token) plus a full reply.
 */
export function callCeilingCents(inputTokens: number): number {
  return inputTokens * 1.25 * IN_CENTS + MAX_TOKENS * OUT_CENTS;
}

/**
 * A call's input tokens, from the token count: 5% and 1,000 tokens on top in case the count
 * runs a little low, plus every token Claude wrote earlier in this question, in case the
 * count leaves out its earlier thinking.
 */
const allowFor = (counted: number, writtenSoFar: number) => Math.ceil(counted * 1.05) + writtenSoFar + 1000;
/** Tokens in lookup results not fetched yet, guessed high (real text runs 3 to 4 characters a token). */
const guessTokens = (chars: number) => Math.ceil(chars / 1.5);

const toolDefs: Anthropic.Beta.BetaTool[] = READ_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
}));

type Client = Pick<Anthropic, "beta">;

/** One call to Anthropic, its failures put in words the owner can act on. */
async function ask<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    explain(e);
  }
}

function explain(e: unknown): never {
  if (e instanceof Anthropic.AuthenticationError) throw new JarvisError("The Anthropic API key wasn't accepted.");
  if (e instanceof Anthropic.RateLimitError) throw new JarvisError("Too many questions at once. Try again in a minute.");
  if (e instanceof Anthropic.APIConnectionError) throw new JarvisError("Couldn't reach Anthropic. Check the internet connection.");
  if (e instanceof Anthropic.APIError) throw new JarvisError(`Jarvis couldn't think that through (${e.status ?? "error"}). Try again.`);
  throw e;
}

/** A failed call that may still have run and been billed: anything but a clear 4xx refusal. */
const mayHaveRun = (e: unknown) => !(e instanceof Anthropic.APIError && e.status !== undefined && e.status >= 400 && e.status < 500);

/** Parse the final JSON answer; tolerate a plain-text reply. */
export function readAnswer(text: string, max = MAX_SPOKEN_CHARS): { screen: string; spoken: string } {
  try {
    const j = JSON.parse(text) as { screen?: unknown; spoken?: unknown };
    const screen = typeof j.screen === "string" ? j.screen.trim() : "";
    const spoken = typeof j.spoken === "string" ? j.spoken.trim() : "";
    if (screen || spoken) return { screen: screen || spoken, spoken: clip(spoken || screen, max) };
  } catch {
    // fall through
  }
  const t = text.trim();
  return { screen: t, spoken: clip(t, max) };
}

/** "2026-12-19" -> "Saturday, 2026-12-19". */
function withWeekday(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : `${d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}, ${day}`;
}

export async function askJarvis(
  question: string,
  ctx: { userId: string; origin: string; who?: string },
  client: Client = new Anthropic(),
): Promise<JarvisAnswer> {
  const status = isStatusReport(question);
  const first = `Today is ${withWeekday(todayLocal())} (Alaska time).\n\nThe owner asked: ${question}`;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: first }];
  const used: string[] = [];
  let cost = 0;
  let resultChars = 0;
  let written = 0;

  try {
    return await loop();
  } catch (e) {
    // Whatever went wrong, the Claude calls already made are still paid for: pass that on.
    const err = e instanceof JarvisError ? e : new JarvisError("Jarvis hit a problem. Try again.");
    if (!(e instanceof JarvisError)) console.error("[jarvis] failed", e);
    err.costCents = cost;
    throw err;
  }

  async function loop(): Promise<JarvisAnswer> {
    // At most MAX_TOOL_CALLS rounds of lookups, then one round that must answer.
    for (let round = 0; round <= MAX_TOOL_CALLS; round++) {
      const lookupsLeft = MAX_TOOL_CALLS - used.length;
      const moreChars = Math.min(MAX_RESULTS_CHARS - resultChars, lookupsLeft * MAX_RESULT_CHARS);
      const canLook = lookupsLeft > 0 && round < MAX_TOOL_CALLS && moreChars > 0;
      const request = (look: boolean): Anthropic.Beta.Messages.MessageCountTokensParams => ({
        model: MODEL,
        system: status ? STATUS_SYSTEM : SYSTEM,
        tools: toolDefs,
        tool_choice: look ? { type: "auto" } : { type: "none" },
        output_config: { effort: "medium", format: { type: "json_schema", schema: ANSWER_SCHEMA } },
        messages,
      });

      // What this call will be sent, counted, and the most it can cost.
      const input = allowFor((await ask(() => client.beta.messages.countTokens(request(canLook)))).input_tokens, written);
      const thisCall = callCeilingCents(input);
      if (cost + thisCall > MAX_QUESTION_CENTS) throw new JarvisError("That question took too much looking up. Try a narrower one.");
      // More lookups only while one more round of them, and then an answer after it, still fit
      // under the ceiling. Otherwise this call gets no tools to use and must answer.
      const answerAfter = callCeilingCents(input + MAX_TOKENS + guessTokens(moreChars) + 2000);
      const mayLook = canLook && cost + thisCall + answerAfter <= MAX_QUESTION_CENTS;

      // One attempt only: the SDK's own retries would make calls the check above never saw.
      // If the call fails in a way that it may still have run and been billed (a lost
      // connection, a timeout, a server error), count the most it could have cost.
      let res: Anthropic.Beta.BetaMessage;
      try {
        res = await client.beta.messages.create(
          { ...request(mayLook), max_tokens: MAX_TOKENS, cache_control: { type: "ephemeral" } },
          { maxRetries: 0 },
        );
      } catch (e) {
        if (mayHaveRun(e)) cost += thisCall;
        explain(e);
      }
      cost += costOf(res.usage);
      written += res.usage.output_tokens ?? 0;

      if (res.stop_reason === "refusal") throw new JarvisError("Jarvis declined that one. Try asking another way.");
      if (res.stop_reason === "max_tokens") throw new JarvisError("That answer ran too long. Try a narrower question.");
      const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (res.stop_reason !== "tool_use" || calls.length === 0) {
        const text = res.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("")
          .trim();
        if (!text) throw new JarvisError("Jarvis came back with nothing. Try again.");
        return { ...readAnswer(text, status ? STATUS_SPOKEN_CHARS : MAX_SPOKEN_CHARS), tools: used, costCents: cost };
      }
      if (!mayLook) break;

      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) results.push(await lookUp(call));
      messages.push({ role: "user", content: results });
    }
    throw new JarvisError("Jarvis needed too many lookups for that. Try a narrower question.");
  }

  async function lookUp(call: Anthropic.Beta.BetaToolUseBlock): Promise<Anthropic.Beta.BetaToolResultBlockParam> {
    const fail = (content: string) => ({ type: "tool_result" as const, tool_use_id: call.id, is_error: true, content });
    const tool = READ_TOOLS.find((t) => t.name === call.name);
    if (!tool) return fail("That tool isn't available to Jarvis.");
    if (used.length >= MAX_TOOL_CALLS || resultChars >= MAX_RESULTS_CHARS) return fail("Lookup limit reached. Answer now with what you have.");
    used.push(call.name);
    const args = call.input && typeof call.input === "object" && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
    try {
      const out = await tool.run(args, ctx);
      const room = Math.min(MAX_RESULT_CHARS, MAX_RESULTS_CHARS - resultChars);
      const json = JSON.stringify(out) ?? "null";
      const content = json.length > room ? json.slice(0, room) + " …(cut off)" : json;
      resultChars += Math.min(json.length, room);
      return { type: "tool_result", tool_use_id: call.id, content };
    } catch (e) {
      const msg = e instanceof ToolInputError ? e.message : "Job Manager couldn't look that up just now.";
      if (!(e instanceof ToolInputError)) console.error(`[jarvis] ${call.name} failed`, e);
      return fail(msg);
    }
  }
}
