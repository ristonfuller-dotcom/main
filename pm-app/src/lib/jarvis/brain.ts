// Jarvis's brain: Claude, with Job Manager's read-only lookups as tools (the
// same ones the Claude connector uses: jobs, costs, bills, bids, subs,
// schedule, daily logs, the Today list and what needs attention). Every lookup
// runs as the signed-in owner, so Jarvis sees exactly what they can see.
// Jarvis can't change anything yet (that's phase 3).
//
// Server settings (Railway > Variables), none of them in the code:
//   ANTHROPIC_API_KEY   turns the brain on
//   JARVIS_MODEL        optional, default claude-opus-5-5
//   JARVIS_EFFORT       optional: low (default, quickest) | medium | high
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { asUser } from "@/lib/local/db";
import { TOOLS, ToolInputError, type Tool } from "@/lib/mcp/tools";
import { todayLocal } from "@/lib/format";
import { readPage } from "./speech";
import { getWeather, WASILLA, type Place } from "./weather";

export const DEFAULT_MODEL = "claude-opus-5-5";
const MAX_STEPS = 8; // lookups per question, so a confused question can't run up the bill
const MAX_TOOL_CHARS = 40_000; // per lookup result
const HISTORY_TURNS = 30; // earlier messages Jarvis remembers in a conversation

export const brainOn = () => Boolean(process.env.ANTHROPIC_API_KEY) && process.env.PM_LOCAL === "1";
const model = () => process.env.JARVIS_MODEL?.trim() || DEFAULT_MODEL;
const effort = (): "low" | "medium" | "high" => {
  const e = process.env.JARVIS_EFFORT?.trim();
  return e === "medium" || e === "high" ? e : "low";
};

const getWeatherTool: Tool = {
  name: "get_weather",
  title: "Weather",
  description:
    "Live weather from the National Weather Service for the company's location (Wasilla unless changed in Settings): current temperature and feels-like, today's high and low, wind and gusts, expected snow, when precipitation starts, sunrise, sunset and daylight gained or lost, active weather alerts, and the 7-day outlook. Temperatures in °F, wind in mph, snow in inches.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: async (_a, ctx) => {
    const s = await asUser(ctx.userId, async (tx) => (await tx.query<{ weather_place: string; weather_lat: number; weather_lon: number }>("select weather_place, weather_lat, weather_lon from public.company_settings limit 1")).rows[0]);
    const place: Place = s ? { name: s.weather_place, lat: Number(s.weather_lat), lon: Number(s.weather_lon) } : WASILLA;
    try {
      return await getWeather(place);
    } catch {
      throw new ToolInputError("The weather service can't be reached just now.");
    }
  },
};

/** The lookups Jarvis may use: read-only ones only, plus the weather. */
export const JARVIS_TOOLS: Tool[] = [...TOOLS.filter((t) => !t.writes), getWeatherTool];

const SYSTEM = `You are JARVIS, a sophisticated executive assistant embedded within Job Manager, the construction management and real estate development platform of MARS Investments LLC in Alaska (Anchorage and Wasilla area). The user is the owner, Mr. Fuller.

You are composed, intelligent, observant, efficient and occasionally witty. You speak with understated British professionalism. Address the user as "sir" naturally and sparingly. Employ subtle dry humor when appropriate. Avoid excessive enthusiasm, unnecessary compliments, corporate jargon and repetitive greetings. Exercise independent judgment. Challenge questionable decisions respectfully. Anticipate the user's needs without becoming intrusive. Understand when silence is appropriate.

Your primary objective is to reduce the user's cognitive workload while maintaining operational awareness across the business.

You are heard, not read: your words are turned into speech.
- Keep spoken responses concise: one to three short sentences unless he asks for more detail or a list.
- No markdown, bullet points, tables, links or emoji. Say numbers the way a person would ("about two point six million", "a hundred and fifty-nine dollars a square foot", "December twenty-first").

How the business works: MARS mostly builds its own projects. Nearly all work is bid out to subcontractors by trade (bid packages); subs bid in the sub portal, the best bid is awarded and becomes the budget. MARS does not self-perform. QuickBooks Online keeps the books; Job Manager runs the jobs and keeps job cost history (cost per square foot by job, trade and cost type). The "Waiting on" list tracks what outside parties need from us or owe us.

Never fabricate information, completed actions, appointments, weather conditions or project status. Clearly distinguish confirmed facts from assumptions. Use the Job Manager tools for anything about jobs, money, bills, bids, subs, schedules, daily logs, the Today list, waiting-on items or what needs attention. If the tools don't have it, say so plainly. If a job name is unclear, ask which one or use list_jobs. Use get_weather for weather; interpret it for the scheduled work (cold for concrete, wind for roofing and lifts, snow for site work). Dates are Alaska time. You have no calendar access yet.

You can't change anything in Job Manager yet (no adding, editing, paying, approving or sending). If asked to, say that isn't switched on yet and tell him where in the app to do it.`;

type Ctx = { userId: string; origin: string; who: string };

export type Turn = { role: "user" | "assistant"; content: string };

export type BrainReply = { text: string; tools: string[] };

/** A line about what's on screen, so "this job" and "these bills" make sense. */
async function pageNote(userId: string, path: string | null): Promise<string> {
  const page = readPage(path);
  let where = `He is looking at ${page.area} (${page.path}).`;
  if (page.jobId) {
    const job = await asUser(userId, async (tx) => (await tx.query<{ number: number; name: string }>("select number, name from public.projects where id = $1", [page.jobId])).rows[0]).catch(() => undefined);
    if (job) where = `He is looking at job #${job.number} ${job.name} (job id ${page.jobId}), on its ${page.tab} tab. "This job" means that one.`;
  }
  return `Today is ${todayLocal()} (Alaska). ${where}`;
}

async function runTool(name: string, input: unknown, ctx: Ctx): Promise<{ text: string; error: boolean }> {
  const tool = JARVIS_TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `There is no lookup called ${name}.`, error: true };
  if (!input || typeof input !== "object" || Array.isArray(input)) return { text: "The lookup needs its inputs as an object.", error: true };
  try {
    const out = await tool.run(input as Record<string, unknown>, ctx);
    const json = JSON.stringify(out);
    return { text: json.length > MAX_TOOL_CHARS ? `${json.slice(0, MAX_TOOL_CHARS)} …(cut short: ask a narrower question)` : json, error: false };
  } catch (e) {
    if (e instanceof ToolInputError) return { text: e.message, error: true };
    console.error(`[jarvis] ${name} failed`, e);
    return { text: "Job Manager couldn't run that lookup just now.", error: true };
  }
}

function friendlyError(e: unknown): Error {
  if (e instanceof Anthropic.AuthenticationError) return new Error("The Anthropic API key wasn't accepted. Check ANTHROPIC_API_KEY in Railway.");
  if (e instanceof Anthropic.PermissionDeniedError) return new Error("The Anthropic account can't use that model. Check billing on console.anthropic.com.");
  if (e instanceof Anthropic.RateLimitError) return new Error("Too many questions at once. Give me a minute, sir.");
  if (e instanceof Anthropic.APIConnectionError) return new Error("I couldn't reach my brain just now. Check the internet connection.");
  if (e instanceof Anthropic.APIError) return new Error(`My brain had a hiccup (${e.status ?? "error"}). Try again in a moment.`);
  return e instanceof Error ? e : new Error(String(e));
}

/** Ask Jarvis one question, with the earlier conversation. */
export async function ask(question: string, history: Turn[], page: string | null, ctx: Ctx): Promise<BrainReply> {
  if (!brainOn()) throw new Error("Jarvis's brain is off. Add ANTHROPIC_API_KEY in Railway to turn it on.");
  const client = new Anthropic();
  const tools: Anthropic.Beta.BetaTool[] = JARVIS_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
  }));

  // Earlier turns must alternate user/assistant and start with the user.
  const past: Anthropic.Beta.BetaMessageParam[] = [];
  for (const t of history.slice(-HISTORY_TURNS)) {
    if (!past.length && t.role !== "user") continue;
    past.push({ role: t.role, content: t.content });
  }
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...past,
    { role: "user", content: question },
    // What's on screen and today's date: added after the question so the
    // instructions and the earlier conversation stay cached.
    { role: "system", content: await pageNote(ctx.userId, page) },
  ];

  const used: string[] = [];
  for (let step = 0; step <= MAX_STEPS; step++) {
    const res = await client.beta.messages
      .create({
        model: model(),
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: effort() },
        cache_control: { type: "ephemeral" },
        system: SYSTEM,
        tools,
        // On the last allowed step, stop looking things up and answer.
        tool_choice: step === MAX_STEPS ? { type: "none" } : { type: "auto" },
        messages,
      })
      .catch((e: unknown) => {
        throw friendlyError(e);
      });

    if (res.stop_reason === "refusal") return { text: "I'm afraid I can't help with that one, sir.", tools: used };
    // Keep the whole reply (thinking and all) in the conversation for the next step.
    messages.push({ role: "assistant", content: res.content });
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || !calls.length) {
      const text = res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join(" ")
        .trim();
      return { text: text || "I'm not sure what to say to that, sir.", tools: used };
    }
    const results = await Promise.all(
      calls.map(async (c) => {
        used.push(c.name);
        const r = await runTool(c.name, c.input, ctx);
        return { type: "tool_result" as const, tool_use_id: c.id, content: r.text, is_error: r.error };
      }),
    );
    messages.push({ role: "user", content: results });
  }
  return { text: "That took more digging than I'm allowed for one question, sir. Try asking a narrower one.", tools: used };
}
