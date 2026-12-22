// "Status report": the show. The facts (threat level, storms, weather, roll call, daylight,
// most overdue, win of the day) are worked out in report.ts; Claude is called once, with no
// lookups, to say them in Jarvis's voice. The screen part is built from the same facts.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { ask, callCeilingCents, costOf, explain, fastOn, fastRefused, JarvisError, MAX_QUESTION_CENTS, MAX_TOKENS, mayHaveRun, MODEL, withWeekday, type Client, type JarvisAnswer } from "./brain";
import { PERSONA } from "./persona";
import { freshSignoff, reportLines, type Mood, type Report } from "./report";
import { clip } from "./voice";

/** Most a status report may be spoken, in characters: about a minute. */
export const STATUS_SPOKEN_CHARS = 900;

const STATUS_SYSTEM = `${PERSONA}

The owner just said "status report". This is the show: the fun one, a minute at most. Here you may be drier and more theatrical than usual, like a flight director who has seen every launch. The boring specifics (this week's tasks, bills, money) have their own questions, so leave them out.

A one-line entrance has already been said for you, so begin with the threat level. You're given the facts as JSON. Say them in this order, skipping any part with nothing in it:
1. "Threat level green", "amber" or "red", with one dry line on why.
2. Storms and weather alerts, before anything else about the weather: when, how bad, and which jobs get hit.
3. The weather: now, today, tomorrow, and the shape of the rest of the week in a sentence. Not a list of numbers.
4. Roll call: quick, like a launch check, a few words a job. "Harbor View, go. Hyer Spur, go. Site work, we have a problem." With more than five jobs, call only the ones that aren't go and say the rest are go.
5. Daylight: how long today, and what has come back since the solstice when that is given and more than a minute.
6. The roast: one jab at the most overdue item, about its age. Aim at the item, never at a person.
7. Win of the day: one good thing that got finished, with a small drumroll in the wording.

Rules:
- Use only the facts given. Invent nothing: no events, numbers, names or reasons. If the weather is null, say the weather service isn't answering.
- No dollar amounts.
- Plain spoken English: no symbols, lists or abbreviations. Say numbers and dates as words.
- 500 to 750 characters for "spoken", without the sign-off.
- "signoff": one short closing sentence, dry and new. It must not repeat or closely resemble any of the recent ones listed.`;

const SCHEMA = {
  type: "object",
  properties: { spoken: { type: "string" }, signoff: { type: "string" } },
  required: ["spoken", "signoff"],
  additionalProperties: false,
} as const;

export type StatusAnswer = JarvisAnswer & { mood: Mood };

export async function statusReport(day: string, report: Report, mood: Mood, recentSignoffs: string[], client: Client = new Anthropic(), entrance = ""): Promise<StatusAnswer> {
  let cost = 0;
  let fast = fastOn();
  const request: Anthropic.Beta.Messages.MessageCountTokensParams = {
    model: MODEL,
    system: STATUS_SYSTEM,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    messages: [
      {
        role: "user",
        content: `Today is ${withWeekday(day)} (Alaska time).\n\nFacts:\n${JSON.stringify(report)}\n\nRecent sign-offs, not to be reused:\n${recentSignoffs.map((s) => `- ${s}`).join("\n") || "(none)"}`,
      },
    ],
  };
  const fail = (message: string): never => {
    const e = new JarvisError(message);
    e.costCents = cost;
    throw e;
  };
  // The facts are small, but the same ceiling holds for every question.
  const input = Math.ceil((await ask(() => client.beta.messages.countTokens(request))).input_tokens * 1.05) + 1000;
  if (callCeilingCents(input, fast) > MAX_QUESTION_CENTS) fail("That report got too big. Try again.");

  let res: Anthropic.Beta.BetaMessage;
  for (;;) {
    try {
      res = await client.beta.messages.stream({ ...request, max_tokens: MAX_TOKENS, ...(fast ? { speed: "fast" as const } : {}) }, { maxRetries: 0 }).finalMessage();
      break;
    } catch (e) {
      if (fast && fastRefused(e)) {
        fast = false;
        continue;
      }
      if (mayHaveRun(e)) cost += callCeilingCents(input, fast);
      try {
        explain(e);
      } catch (known) {
        if (known instanceof JarvisError) known.costCents = cost;
        throw known;
      }
    }
  }
  cost += costOf(res.usage);
  if (res.stop_reason === "refusal") fail("Jarvis declined that one. Try again.");
  if (res.stop_reason === "max_tokens") fail("That report ran too long. Try again.");
  const text = res.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let said = { spoken: "", signoff: "" };
  try {
    said = { ...said, ...(JSON.parse(text) as typeof said) };
  } catch {
    said.spoken = text;
  }
  if (!said.spoken?.trim()) fail("Jarvis came back with nothing. Try again.");
  const signoff = freshSignoff(String(said.signoff ?? ""), recentSignoffs);
  const opening = entrance ? `${entrance} ` : "";
  const spoken = `${opening}${clip(said.spoken.trim(), STATUS_SPOKEN_CHARS - opening.length - signoff.length - 1)} ${signoff}`;
  return { screen: reportLines(report), spoken, tools: ["status_report"], did: [], open: null, costCents: cost, mood };
}
