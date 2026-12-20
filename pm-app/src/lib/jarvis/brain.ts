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
 * Most one question may spend on Claude, in US cents. Before every call Jarvis works out
 * an upper estimate of what that call can cost (see nextCallCents) and never starts one
 * that could go past this, so it is a ceiling, not a point where it starts to stop.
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

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    screen: { type: "string" },
    spoken: { type: "string" },
  },
  required: ["screen", "spoken"],
  additionalProperties: false,
} as const;

// List prices, US cents per token. Opus 5.5 is $4 in / $20 out per million tokens; cache
// reads are 5% of the input price and cache writes 125%. A refused question can be finished
// by a fallback model: anything other than Opus 5.5 is priced at the dearest current model's
// rates ($10 / $50), so the record never runs low.
type Rates = { in: number; out: number };
const OPUS: Rates = { in: 400 / 1_000_000, out: 2000 / 1_000_000 };
const DEAREST: Rates = { in: 1000 / 1_000_000, out: 5000 / 1_000_000 };
const ratesFor = (model?: string | null): Rates => (!model || model === MODEL ? OPUS : DEAREST);

type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };

/** What one Claude call cost, in US cents. */
export function costOf(usage: Usage, model?: string | null): number {
  const r = ratesFor(model);
  const input = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) * 0.05 + (usage.cache_creation_input_tokens ?? 0) * 1.25;
  return input * r.in + (usage.output_tokens ?? 0) * r.out;
}

/** Every input token one call was sent, cached or not. */
const sentTokens = (u: Usage) => (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
/** Tokens in some text, estimated high: real text and JSON run 3 to 4 characters a token. */
const tokensIn = (chars: number) => Math.ceil(chars / 2);
/** Room for the API's own tool instructions and the output format. */
const OVERHEAD_TOKENS = 2000;
/** Room for the wrapping around each tool result (its type and id), in characters. */
const RESULT_WRAP_CHARS = 100;

/**
 * The most the next call can cost, for an upper estimate of the tokens it will be sent:
 * all of it priced as uncached input (cache writes at 125%), plus a full reply.
 */
export function nextCallCents(inputTokens: number, model?: string | null): number {
  const r = ratesFor(model);
  return inputTokens * 1.25 * r.in + MAX_TOKENS * r.out;
}

const toolDefs: Anthropic.Beta.BetaTool[] = READ_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
}));
const FIXED_CHARS = SYSTEM.length + JSON.stringify(toolDefs).length + JSON.stringify(ANSWER_SCHEMA).length;

type Client = Pick<Anthropic, "beta">;

/** Parse the final JSON answer; tolerate a plain-text reply. */
export function readAnswer(text: string): { screen: string; spoken: string } {
  try {
    const j = JSON.parse(text) as { screen?: unknown; spoken?: unknown };
    const screen = typeof j.screen === "string" ? j.screen.trim() : "";
    const spoken = typeof j.spoken === "string" ? j.spoken.trim() : "";
    if (screen || spoken) return { screen: screen || spoken, spoken: clip(spoken || screen, MAX_SPOKEN_CHARS) };
  } catch {
    // fall through
  }
  const t = text.trim();
  return { screen: t, spoken: clip(t, MAX_SPOKEN_CHARS) };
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
  const first = `Today is ${withWeekday(todayLocal())} (Alaska time).\n\nThe owner asked: ${question}`;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: first }];
  const used: string[] = [];
  let cost = 0;
  let resultChars = 0;
  // Upper estimate of what the next call will be sent, and the model that answered last.
  let nextInput = tokensIn(FIXED_CHARS + first.length) + OVERHEAD_TOKENS;
  let lastModel: string | null = MODEL;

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
      const thisCall = nextCallCents(nextInput, lastModel);
      if (cost + thisCall > MAX_QUESTION_CENTS) throw new JarvisError("That question took too much looking up. Try a narrower one.");
      // More lookups only while one more round of them, and then an answer after it, still fit
      // under the ceiling. Otherwise this call has no tools to use and must answer.
      const lookupsLeft = MAX_TOOL_CALLS - used.length;
      const moreChars = Math.min(MAX_RESULTS_CHARS - resultChars, lookupsLeft * MAX_RESULT_CHARS);
      const answerAfter = nextCallCents(nextInput + MAX_TOKENS + tokensIn(moreChars) + OVERHEAD_TOKENS, lastModel);
      const mayLook = lookupsLeft > 0 && round < MAX_TOOL_CALLS && moreChars > 0 && cost + thisCall + answerAfter <= MAX_QUESTION_CENTS;

      let res: Anthropic.Beta.BetaMessage;
      try {
        res = await client.beta.messages.create({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          cache_control: { type: "ephemeral" },
          system: SYSTEM,
          tools: toolDefs,
          tool_choice: { type: mayLook ? "auto" : "none" },
          output_config: { effort: "medium", format: { type: "json_schema", schema: ANSWER_SCHEMA } },
          messages,
        });
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) throw new JarvisError("The Anthropic API key wasn't accepted.");
        if (e instanceof Anthropic.RateLimitError) throw new JarvisError("Too many questions at once. Try again in a minute.");
        if (e instanceof Anthropic.APIConnectionError) throw new JarvisError("Couldn't reach Anthropic. Check the internet connection.");
        if (e instanceof Anthropic.APIError) throw new JarvisError(`Jarvis couldn't think that through (${e.status ?? "error"}). Try again.`);
        throw e;
      }
      lastModel = res.model ?? MODEL;
      cost += costOf(res.usage, lastModel);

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
        return { ...readAnswer(text), tools: used, costCents: cost };
      }
      if (!mayLook) break;

      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) results.push(await lookUp(call));
      messages.push({ role: "user", content: results });
      // Next call: everything this one was sent, what it wrote (sent back as it was), and the results.
      const addedChars = results.reduce((n, r) => n + (typeof r.content === "string" ? r.content.length : 0) + RESULT_WRAP_CHARS, 0);
      nextInput = sentTokens(res.usage) + (res.usage.output_tokens ?? 0) + tokensIn(addedChars) + OVERHEAD_TOKENS;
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
