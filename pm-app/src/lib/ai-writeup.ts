// Plain-English bid write-up from the bid helper's numbers, written by Claude.
// Only runs when ANTHROPIC_API_KEY is set; nothing is sent anywhere otherwise.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";

export const aiEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY);

export type WriteUpInput = {
  squareFeet: number;
  units: number | null;
  jobType: string | null;
  escalationPct: number;
  notes: string;
  jobs: { name: string; squareFeet: number; total: number; perSf: number; basis: string }[];
  categories: { category: string; avg: number; min: number; max: number; jobsWithIt: number; suggested: number }[];
  total: number;
};

const SYSTEM = `You help a small construction company in Alaska price new jobs from its own past jobs.
You get the cost-per-square-foot numbers from their past jobs and the suggested budget for a new job.
Write for a busy owner who is not an accountant. Short sentences. No jargon. US dollars.

Write these sections, with these exact headings:
## The short version
Two or three sentences: the suggested budget, the $/sf, and how confident the numbers are.
## Check these lines
The categories most likely to be wrong: wide low-to-high ranges, categories backed by only one job, categories that are missing but a job like this normally needs (for example permits, site work, utilities, winter heat). Say why in one line each. At most 8.
## Things the past jobs may not cover
Anything in the owner's notes that the past jobs probably did not include, and what to price separately.
## Draft scope for the client
A short, plain proposal paragraph the owner could paste into an estimate. No prices in this section.

Only use the numbers given. Never invent a past job or a price. If the data is thin, say so.`;

export async function writeUpBid(input: WriteUpInput): Promise<string> {
  if (!aiEnabled()) throw new Error("Add an ANTHROPIC_API_KEY to turn on the write-up.");
  const client = new Anthropic();
  const message = await client.messages
    .stream({
      model: "claude-opus-5-5",
      max_tokens: 8000,
      thinking: { type: "adaptive" },
      system: SYSTEM,
      messages: [{ role: "user", content: `Here are the numbers as JSON:\n\n${JSON.stringify(input, null, 2)}` }],
    })
    .finalMessage()
    .catch((e: unknown) => {
      if (e instanceof Anthropic.AuthenticationError) throw new Error("The Anthropic API key wasn't accepted. Check it in the settings file.");
      if (e instanceof Anthropic.RateLimitError) throw new Error("Too many requests right now. Wait a minute and try again.");
      if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach Anthropic. Check the internet connection.");
      if (e instanceof Anthropic.APIError) throw new Error(`The write-up failed (${e.status ?? "error"}). Try again in a minute.`);
      throw e;
    });
  if (message.stop_reason === "refusal") throw new Error("The write-up was declined. Try rewording your notes.");
  const out = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!out) throw new Error("The write-up came back empty. Try again.");
  return out;
}
