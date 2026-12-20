// Jarvis's thinking: answers the owner's question with Claude, which can look things
// up with Job Manager's own read-only tools (the same ones the Claude connector
// uses, run as the owner so the database's own rules apply). Nothing here can
// change data: the list tools that write are left out.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { TOOLS, ToolInputError } from "@/lib/mcp/tools";
import { todayLocal } from "@/lib/format";
import { MAX_SPOKEN_CHARS } from "./voice";

export const MODEL = "claude-opus-5-5";
/** Most lookups Jarvis may make for one question. */
export const MAX_TOOL_CALLS = 4;

export const READ_TOOLS = TOOLS.filter((t) => !t.writes);

export type JarvisAnswer = {
  /** Full answer for the screen, with figures. */
  screen: string;
  /** Short answer for Jarvis to say out loud (money rule applied later, in code). */
  spoken: string;
  tools: string[];
  costCents: number;
};

/** A problem Jarvis can explain. costCents is what was already spent on the question. */
export class JarvisError extends Error {
  costCents = 0;
}
/** Most one question may spend on Claude before Jarvis stops looking things up. */
export const MAX_QUESTION_CENTS = 30;

const SYSTEM = `You are Jarvis, the voice assistant inside Job Manager, the construction job software for MARS Investments LLC, a small builder in Alaska.
The owner talks to you out loud. Answer the question using the tools, which read Job Manager's live data (jobs, schedules, daily logs, the Today list, what needs attention, costs, bids, subs and bills).
Rules:
- Only state facts that came from the tools in this conversation. If the tools don't have it, say you don't know.
- You can only read. If asked to change something, say that it has to be done in Job Manager for now.
- Dates are Alaska time. Today is given in the question.
- Be brief and direct, like a capable assistant. No greetings, no filler, no offers of more help.
Reply with JSON:
- "screen": the full answer for the screen, plain text, short lines, figures included.
- "spoken": what you say out loud, at most two short sentences and ${MAX_SPOKEN_CHARS} characters, plain words, no lists, no symbols, no links. Do not say dollar amounts unless the owner asked about money; say "the numbers are on screen" instead.`;

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    screen: { type: "string" },
    spoken: { type: "string" },
  },
  required: ["screen", "spoken"],
  additionalProperties: false,
} as const;

// Opus 5.5 list prices, US cents per token (cache reads are cheaper, counted at input rate to stay safe).
const IN_CENTS = 400 / 1_000_000;
const OUT_CENTS = 2000 / 1_000_000;

export function costOf(usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number {
  const input = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) * 1.25;
  return input * IN_CENTS + (usage.output_tokens ?? 0) * OUT_CENTS;
}

const toolDefs: Anthropic.Beta.BetaTool[] = READ_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
}));

type Client = Pick<Anthropic, "beta">;

/** Parse the final JSON answer; tolerate a plain-text reply. */
export function readAnswer(text: string): { screen: string; spoken: string } {
  try {
    const j = JSON.parse(text) as { screen?: unknown; spoken?: unknown };
    const screen = typeof j.screen === "string" ? j.screen.trim() : "";
    const spoken = typeof j.spoken === "string" ? j.spoken.trim() : "";
    if (screen || spoken) return { screen: screen || spoken, spoken: (spoken || screen).slice(0, MAX_SPOKEN_CHARS) };
  } catch {
    // fall through
  }
  const t = text.trim();
  return { screen: t, spoken: t.slice(0, MAX_SPOKEN_CHARS) };
}

export async function askJarvis(
  question: string,
  ctx: { userId: string; origin: string; who?: string },
  client: Client = new Anthropic(),
): Promise<JarvisAnswer> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: `Today is ${todayLocal()}.\n\nThe owner asked: ${question}` },
  ];
  const used: string[] = [];
  let cost = 0;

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
  for (let round = 0; round <= MAX_TOOL_CALLS; round++) {
    if (cost >= MAX_QUESTION_CENTS) throw new JarvisError("That question took too much looking up. Try a narrower one.");
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: SYSTEM,
        tools: toolDefs,
        output_config: { effort: "low", format: { type: "json_schema", schema: ANSWER_SCHEMA } },
        messages,
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new JarvisError("The Anthropic API key wasn't accepted.");
      if (e instanceof Anthropic.RateLimitError) throw new JarvisError("Too many questions at once. Try again in a minute.");
      if (e instanceof Anthropic.APIConnectionError) throw new JarvisError("Couldn't reach Anthropic. Check the internet connection.");
      if (e instanceof Anthropic.APIError) throw new JarvisError(`Jarvis couldn't think that through (${e.status ?? "error"}). Try again.`);
      throw e;
    }
    cost += costOf(res.usage);

    if (res.stop_reason === "refusal") throw new JarvisError("Jarvis declined that one. Try asking another way.");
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

    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      const tool = READ_TOOLS.find((t) => t.name === call.name);
      if (!tool) {
        results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content: "That tool isn't available to Jarvis." });
        continue;
      }
      if (used.length >= MAX_TOOL_CALLS) {
        results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content: "Lookup limit reached. Answer now with what you have." });
        continue;
      }
      used.push(call.name);
      const args = call.input && typeof call.input === "object" && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
      try {
        const out = await tool.run(args, ctx);
        const json = JSON.stringify(out);
        results.push({ type: "tool_result", tool_use_id: call.id, content: json.length > 20_000 ? json.slice(0, 20_000) + " …(cut off)" : json });
      } catch (e) {
        const msg = e instanceof ToolInputError ? e.message : "Job Manager couldn't look that up just now.";
        if (!(e instanceof ToolInputError)) console.error(`[jarvis] ${call.name} failed`, e);
        results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content: msg });
      }
    }
    messages.push({ role: "user", content: results });
  }
  throw new JarvisError("Jarvis needed too many lookups for that. Try a narrower question.");
  }
}
