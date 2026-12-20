// Talk to Jarvis: the answer loop (read-only lookups, at most 8, then a forced answer),
// the per-question spending ceiling, the ElevenLabs calls, and the daily and monthly limits.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import Anthropic from "@anthropic-ai/sdk";

const { pg, writeRan, readRan } = vi.hoisted(() => ({
  pg: { current: null as unknown as PGlite },
  writeRan: vi.fn(),
  readRan: vi.fn(async (args: Record<string, unknown>) => ({ jobs: [{ name: "Harbor View", status: "done", args }] }) as unknown),
}));

vi.mock("@/lib/local/db", () => ({ asAdmin: (fn: (db: PGlite) => unknown) => fn(pg.current) }));
vi.mock("@/lib/mcp/tools", () => {
  class ToolInputError extends Error {}
  const schema = { type: "object", properties: {}, additionalProperties: false };
  return {
    ToolInputError,
    TOOLS: [
      { name: "list_jobs", title: "Jobs", description: "Jobs", inputSchema: schema, run: (a: Record<string, unknown>) => readRan(a) },
      { name: "get_job", title: "Job", description: "One job", inputSchema: schema, run: async () => { throw new ToolInputError('No job matches "zzz".'); } },
      { name: "add_to_my_list", title: "Add", description: "Adds", inputSchema: schema, writes: true, run: writeRan },
    ],
  };
});

import {
  askJarvis,
  callCeilingCents,
  costOf,
  isStatusReport,
  STATUS_SPOKEN_CHARS,
  JarvisError,
  readAnswer,
  READ_TOOLS,
  MAX_QUESTION_CENTS,
  MAX_RESULT_CHARS,
  MAX_RESULTS_CHARS,
  MAX_TOKENS,
  MAX_TOOL_CALLS,
} from "@/lib/jarvis/brain";
import { clip, MAX_LISTEN_CENTS, MAX_SPOKEN_CHARS, SPEAK_CENTS_PER_CHAR, speak, transcribe } from "@/lib/jarvis/voice";
import { claimQuestion, finishQuestion, RESERVE_CENTS } from "@/lib/jarvis/limits";

type Block = Record<string, unknown>;
type Reply = { stop_reason: string; content: Block[] };
/** A stand-in for Claude. count: what the token count says each call will be sent (by call number). */
function fakeClaude(replies: Reply[], usage = { input_tokens: 1000, output_tokens: 100 }, count: (n: number) => number = () => 1000) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        countTokens: vi.fn(async () => ({ input_tokens: count(calls.length) })),
        create: vi.fn(async (req: Record<string, unknown>) => {
          calls.push(JSON.parse(JSON.stringify(req)));
          const r = replies.shift();
          if (!r) throw new Error("no more replies");
          return { ...r, usage };
        }),
      },
    },
  };
  return { client: client as never, calls };
}
const ctx = { userId: "u1", origin: "https://jobs.example.test" };
const lookup = (id: string): Reply => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name: "list_jobs", input: {} }] });
const answer = (screen: string, spoken: string): Reply => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ screen, spoken }) }] });

beforeEach(() => {
  readRan.mockClear();
});

describe("Jarvis answers", () => {
  it("only gets the read-only tools", () => {
    expect(READ_TOOLS.map((t) => t.name)).toEqual(["list_jobs", "get_job"]);
  });

  it("looks things up, then answers in two parts, figures and all", async () => {
    const { client, calls } = fakeClaude([
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "list_jobs", input: { status: "all" } }] },
      answer("Harbor View: done, $2,946,427", "Harbor View is done. It came in at about $2.9 million."),
    ]);
    const a = await askJarvis("How's Harbor View?", ctx, client);
    // Figures are spoken now (the owner's decision): nothing is taken out.
    expect(a).toMatchObject({ screen: "Harbor View: done, $2,946,427", spoken: "Harbor View is done. It came in at about $2.9 million.", tools: ["list_jobs"] });
    expect(a.costCents).toBeGreaterThan(0);
    expect(readRan).toHaveBeenCalledWith({ status: "all" });
    // The tools Claude was offered never include one that writes.
    expect((calls[0].tools as { name: string }[]).map((t) => t.name)).not.toContain("add_to_my_list");
    expect(calls[0]).toMatchObject({ model: "claude-opus-5-5", tool_choice: { type: "auto" }, output_config: { effort: "medium" }, cache_control: { type: "ephemeral" } });
    // No server-side fallback: it could bill two models for one call, past the ceiling.
    expect(calls[0].fallbacks).toBeUndefined();
    // Claude is told the weekday, so "this week" means something.
    expect((calls[0].messages as { content: string }[])[0].content).toMatch(/^Today is (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \d{4}-\d\d-\d\d \(Alaska time\)/);
    // The lookup's result went back to Claude.
    const second = calls[1].messages as { role: string; content: Block[] }[];
    expect(second.at(-1)!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
  });

  it("refuses a write tool even if Claude asks for one, and passes tool errors back", async () => {
    const { client, calls } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "w", name: "add_to_my_list", input: { title: "x" } },
          { type: "tool_use", id: "g", name: "get_job", input: { job: "zzz" } },
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "plain text answer" }] },
    ]);
    const a = await askJarvis("Add milk to my list", ctx, client);
    expect(writeRan).not.toHaveBeenCalled();
    const results = (calls[1].messages as { content: Block[] }[]).at(-1)!.content;
    expect(results[0]).toMatchObject({ tool_use_id: "w", is_error: true });
    expect(results[1]).toMatchObject({ tool_use_id: "g", is_error: true, content: 'No job matches "zzz".' });
    expect(a.screen).toBe("plain text answer");
  });

  it(`makes at most ${MAX_TOOL_CALLS} lookups, then has to answer with what it has`, async () => {
    const loops = Array.from({ length: MAX_TOOL_CALLS }, (_, i) => lookup(`x${i}`));
    const { client, calls } = fakeClaude([...loops, answer("Week", "Here's the week.")]);
    const a = await askJarvis("update for the week", ctx, client);
    expect(readRan).toHaveBeenCalledTimes(MAX_TOOL_CALLS);
    expect(a.spoken).toBe("Here's the week.");
    expect(calls.slice(0, MAX_TOOL_CALLS).every((c) => (c.tool_choice as { type: string }).type === "auto")).toBe(true);
    // The last call can't look anything up.
    expect(calls.at(-1)!.tool_choice).toEqual({ type: "none" });
  });

  it("gives up if Claude still asks for lookups when it must answer", async () => {
    const loops = Array.from({ length: MAX_TOOL_CALLS + 3 }, (_, i) => lookup(`x${i}`));
    const { client, calls } = fakeClaude(loops);
    await expect(askJarvis("loop forever", ctx, client)).rejects.toThrow(/too many lookups/);
    expect(readRan).toHaveBeenCalledTimes(MAX_TOOL_CALLS);
    expect(calls.length).toBe(MAX_TOOL_CALLS + 1);
  });

  it("keeps what a failed question already cost", async () => {
    const { client } = fakeClaude([lookup("t1"), { stop_reason: "refusal", content: [] }]);
    const err = await askJarvis("?", ctx, client).catch((e) => e);
    expect(err).toBeInstanceOf(JarvisError);
    // Two Claude calls were made and paid for before the refusal.
    expect(err.costCents).toBeCloseTo(2 * costOf({ input_tokens: 1000, output_tokens: 100 }));
  });

  it("stops looking things up when another round and an answer wouldn't fit under the ceiling", async () => {
    // The second call will be sent 60,000 tokens: room for it, but not for more lookups and an answer after.
    const { client, calls } = fakeClaude([lookup("a"), answer("s", "Done.")], { input_tokens: 5000, output_tokens: 100 }, (n) => (n === 0 ? 5000 : 60_000));
    const a = await askJarvis("?", ctx, client);
    expect(a.spoken).toBe("Done.");
    expect(calls[0].tool_choice).toEqual({ type: "auto" });
    expect(calls[1].tool_choice).toEqual({ type: "none" });
    expect(a.costCents).toBeLessThanOrEqual(MAX_QUESTION_CENTS);
  });

  it("leaves a weekly update room for all its lookups", async () => {
    // Seven lookups at once (about 8,000 characters each), then one more, then the answer.
    readRan.mockImplementation(async () => ({ rows: "r".repeat(8000) }));
    const seven: Reply = { stop_reason: "tool_use", content: [1, 2, 3, 4, 5, 6, 7].map((k) => ({ type: "tool_use", id: `w${k}`, name: "list_jobs", input: {} })) };
    const { client, calls } = fakeClaude([seven, lookup("bids"), answer("Week", "Here's the week.")], { input_tokens: 6000, output_tokens: 1500 }, (n) => [6000, 26_000, 33_000][n]);
    const a = await askJarvis("Give me an update for the week", ctx, client);
    readRan.mockReset();
    readRan.mockImplementation(async (args: Record<string, unknown>) => ({ jobs: [{ name: "Harbor View", status: "done", args }] }));
    expect(a.tools.length).toBe(8);
    expect(calls.map((c) => (c.tool_choice as { type: string }).type)).toEqual(["auto", "auto", "none"]);
  });

  it("makes each call once, and counts a lost one at the most it could have cost", async () => {
    const { client, calls } = fakeClaude([lookup("a")]);
    const create = (client as unknown as { beta: { messages: { create: ReturnType<typeof vi.fn> } } }).beta.messages.create;
    const real = create.getMockImplementation()!;
    create.mockImplementation(async (req: Record<string, unknown>, opts?: unknown) => {
      if (calls.length === 1) {
        calls.push(req);
        throw new Anthropic.APIConnectionError({ message: "connection lost" });
      }
      return real(req, opts);
    });
    const err = await askJarvis("?", ctx, client).catch((e) => e);
    expect(err.message).toMatch(/Couldn't reach Anthropic/);
    // No SDK retries behind the ceiling check.
    expect(create.mock.calls.every((c) => (c[1] as { maxRetries?: number })?.maxRetries === 0)).toBe(true);
    // The first call as billed, the lost one at its ceiling.
    expect(err.costCents).toBeGreaterThan(costOf({ input_tokens: 1000, output_tokens: 100 }) + MAX_TOKENS * 0.002);
    expect(err.costCents).toBeLessThanOrEqual(MAX_QUESTION_CENTS);
  });

  it("doesn't start a call that could take the question past the ceiling", async () => {
    // Dense lookup results: the count says the next call would be sent 200,000 tokens.
    const { client, calls } = fakeClaude([lookup("a"), answer("s", "Done.")], { input_tokens: 5000, output_tokens: 100 }, (n) => (n === 0 ? 5000 : 200_000));
    const err = await askJarvis("?", ctx, client).catch((e) => e);
    expect(err.message).toMatch(/too much looking up/);
    expect(calls.length).toBe(1);
    expect(err.costCents).toBeLessThanOrEqual(MAX_QUESTION_CENTS);
  });

  it(`never spends more than ${MAX_QUESTION_CENTS} cents on Claude, even at the worst`, async () => {
    // Worst case: every lookup comes back as big as allowed, every character is a token,
    // every call writes a full reply, and the count leaves out everything Claude wrote before.
    readRan.mockImplementation(async () => ({ rows: "r".repeat(50_000) }));
    const tokens = (req: Record<string, unknown>) => JSON.stringify({ ...req, max_tokens: undefined, cache_control: undefined }).length;
    let spent = 0;
    const countTokens = vi.fn(async (req: Record<string, unknown>) => ({ input_tokens: tokens(req) }));
    const create = vi.fn(async (req: Record<string, unknown> & { messages: { role: string }[] }) => {
      const resent = req.messages.filter((m) => m.role === "assistant").length * 8000;
      const usage = { cache_creation_input_tokens: tokens(req) + resent, output_tokens: 8000 };
      spent += costOf(usage);
      const id = `c${create.mock.calls.length}`;
      return { stop_reason: "tool_use", usage, content: [1, 2, 3].map((k) => ({ type: "tool_use", id: `${id}-${k}`, name: "list_jobs", input: {} })) };
    });
    const err = await askJarvis("everything", ctx, { beta: { messages: { countTokens, create } } } as never).catch((e) => e);
    readRan.mockReset();
    readRan.mockImplementation(async (args: Record<string, unknown>) => ({ jobs: [{ name: "Harbor View", status: "done", args }] }));
    expect(err).toBeInstanceOf(JarvisError);
    expect(create.mock.calls.length).toBeGreaterThan(1);
    expect(spent).toBeLessThanOrEqual(MAX_QUESTION_CENTS);
    expect(err.costCents).toBeCloseTo(spent);
  });

  it("cuts big lookups down, one at a time and all together", async () => {
    readRan.mockImplementation(async () => ({ rows: "r".repeat(70_000) }));
    const { client, calls } = fakeClaude([
      { stop_reason: "tool_use", content: [1, 2, 3, 4, 5, 6].map((k) => ({ type: "tool_use", id: `b${k}`, name: "list_jobs", input: {} })) },
      answer("s", "Done."),
    ]);
    await askJarvis("?", ctx, client);
    readRan.mockReset();
    readRan.mockImplementation(async (args: Record<string, unknown>) => ({ jobs: [{ name: "Harbor View", status: "done", args }] }));
    const results = (calls[1].messages as { content: Block[] }[]).at(-1)!.content;
    const sizes = results.map((r) => String(r.content).replace(" …(cut off)", "").length);
    expect(Math.max(...sizes)).toBe(MAX_RESULT_CHARS);
    const total = MAX_RESULTS_CHARS / MAX_RESULT_CHARS;
    expect(sizes.slice(0, total).reduce((a, b) => a + b, 0)).toBe(MAX_RESULTS_CHARS);
    // Past the total, a lookup isn't run and Claude is told to answer.
    expect(results[total]).toMatchObject({ is_error: true, content: expect.stringMatching(/Lookup limit/) });
  });

  it("says no when Claude declines, and when the answer runs too long", async () => {
    await expect(askJarvis("?", ctx, fakeClaude([{ stop_reason: "refusal", content: [] }]).client)).rejects.toThrow(/declined/);
    await expect(askJarvis("?", ctx, fakeClaude([{ stop_reason: "max_tokens", content: [{ type: "text", text: '{"screen":"…' }] }]).client)).rejects.toThrow(/ran too long/);
  });

  it("prices calls the way Anthropic bills them", () => {
    expect(costOf({ input_tokens: 1_000_000 })).toBeCloseTo(400);
    expect(costOf({ output_tokens: 1_000_000 })).toBeCloseTo(2000);
    expect(costOf({ cache_read_input_tokens: 1_000_000 })).toBeCloseTo(20);
    expect(costOf({ cache_creation_input_tokens: 1_000_000 })).toBeCloseTo(500);
    // A call's ceiling: every input token written to the cache, and a full reply.
    expect(callCeilingCents(1_000_000)).toBeCloseTo(500 + MAX_TOKENS * 0.002);
  });

  it("reads a broken or plain answer safely and keeps the spoken part to a minute", () => {
    expect(readAnswer("just words")).toEqual({ screen: "just words", spoken: "just words" });
    expect(readAnswer(JSON.stringify({ screen: "s", spoken: "x".repeat(3000) })).spoken.length).toBe(MAX_SPOKEN_CHARS);
  });

  it("cuts a long spoken answer at the end of a sentence", () => {
    const s = "Framing is done on Harbor View. ".repeat(40);
    const out = clip(s, MAX_SPOKEN_CHARS);
    expect(out.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS);
    expect(out.endsWith("Harbor View.")).toBe(true);
    expect(clip("short", 10)).toBe("short");
  });
});

describe("Jarvis status report (code word)", () => {
  it("knows the code word, said or typed", () => {
    for (const q of ["Jarvis, status report.", "status report", "Status report!", "Hey Jarvis, status report", "Give me a status report", "Jarvis, give me the status report please", "Status report, Jarvis.", "OK Jarvis status report"]) {
      expect(isStatusReport(q)).toBe(true);
    }
    for (const q of ["What's the status report on Spruce Ridge?", "Where's the status report I sent the bank?", "status", "report", "Give me an update for the week", "Jarvis, status report on Elm Court"]) {
      expect(isStatusReport(q)).toBe(false);
    }
  });

  it("briefs in its own style, kept to about 45 seconds", async () => {
    const { client, calls } = fakeClaude([lookup("s1"), answer("Late: drywall", "Status report. " + "Drywall slipped to Thursday. ".repeat(40))]);
    const a = await askJarvis("Jarvis, status report", ctx, client);
    expect(calls[0].system).toMatch(/code word "status report"/);
    expect(a.spoken.length).toBeLessThanOrEqual(STATUS_SPOKEN_CHARS);
    expect(a.spoken.endsWith("Thursday.")).toBe(true);
    // Same read-only tools as any other question.
    expect((calls[0].tools as { name: string }[]).map((t) => t.name)).toEqual(["list_jobs", "get_job"]);
  });

  it("answers ordinary questions the ordinary way", async () => {
    const { client, calls } = fakeClaude([answer("s", "Framing starts Monday.")]);
    await askJarvis("When does framing start?", ctx, client);
    expect(calls[0].system).not.toMatch(/code word/);
  });
});

describe("Jarvis voice (ElevenLabs)", () => {
  beforeAll(() => {
    process.env.ELEVENLABS_API_KEY = "test-key";
    process.env.ELEVENLABS_VOICE_ID = "voice123";
  });

  it(`speaks in the Jarvis voice, at most ${MAX_SPOKEN_CHARS} characters`, async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const out = await speak("y".repeat(3000), fetcher as never);
    expect(out.byteLength).toBe(3);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/text-to-speech/voice123");
    expect((init.headers as Record<string, string>)["xi-api-key"]).toBe("test-key");
    expect(JSON.parse(init.body as string).text.length).toBe(MAX_SPOKEN_CHARS);
  });

  it("turns the recording into text, and explains failures", async () => {
    const ok = vi.fn(async () => Response.json({ text: " what's on today " }));
    expect(await transcribe(new Blob(["a"], { type: "audio/webm" }), ok as never)).toBe("what's on today");
    const busy = vi.fn(async () => new Response("slow down", { status: 429 }));
    await expect(transcribe(new Blob(["a"]), busy as never)).rejects.toThrow(/busy or out of credits/);
  });
});

describe("Jarvis limits", () => {
  beforeAll(async () => {
    pg.current = new PGlite();
    await pg.current.exec(`create table public.jarvis_questions (
      id uuid primary key default gen_random_uuid(), user_id uuid not null, asked_at timestamptz not null default now(),
      how text not null, question text, answer text, spoken text, tools text[] not null default '{}',
      status text not null default 'started', error text, cost_cents numeric(10,2) not null default 0, ms integer)`);
    process.env.JARVIS_DAILY_LIMIT = "3";
    process.env.JARVIS_MONTHLY_CAP_USD = "100";
  });
  afterAll(() => {
    delete process.env.JARVIS_DAILY_LIMIT;
    delete process.env.JARVIS_MONTHLY_CAP_USD;
  });
  const u = "00000000-0000-0000-0000-000000000001";
  const v = "00000000-0000-0000-0000-000000000002";

  it("holds back at least the most one question can cost", () => {
    // Claude's ceiling, the longest spoken answer, and the biggest recording.
    expect(RESERVE_CENTS).toBeGreaterThanOrEqual(MAX_QUESTION_CENTS + MAX_SPOKEN_CHARS * SPEAK_CENTS_PER_CHAR + MAX_LISTEN_CENTS);
    expect(RESERVE_CENTS).toBe(140);
  });

  it("allows the daily number of questions, even when asked all at once", async () => {
    const claims = await Promise.all([1, 2, 3, 4, 5].map(() => claimQuestion(u, "typed")));
    expect(claims.filter((c) => c.ok).length).toBe(3);
    expect(claims.find((c) => !c.ok)).toMatchObject({ reason: expect.stringMatching(/daily limit/) });
    // Yesterday's questions don't count.
    await pg.current.query("update public.jarvis_questions set asked_at = now() - interval '1 day' where user_id = $1", [u]);
    expect((await claimQuestion(u, "voice")).ok).toBe(true);
  });

  it("stops at the monthly spending cap and records what each answer cost", async () => {
    process.env.JARVIS_MONTHLY_CAP_USD = "1";
    const c = await claimQuestion(v, "typed");
    // $1 a month is less than one question's reserve.
    expect(c).toMatchObject({ ok: false, reason: expect.stringMatching(/spending cap/) });
    process.env.JARVIS_MONTHLY_CAP_USD = "3";
    const c2 = await claimQuestion(v, "typed");
    if (!c2.ok) throw new Error("expected a claim");
    await finishQuestion(c2.id, { question: "q", answer: "a", spoken: "s", tools: ["list_jobs"], status: "answered", costCents: 200.456, ms: 5 });
    const [row] = (await pg.current.query<{ cost_cents: string; tools: string[]; status: string }>("select cost_cents::text, tools, status from public.jarvis_questions where id = $1", [c2.id])).rows;
    expect(row).toEqual({ cost_cents: "200.46", tools: ["list_jobs"], status: "answered" });
    expect(await claimQuestion(v, "typed")).toMatchObject({ ok: false, reason: expect.stringMatching(/spending cap/) });
  });

  it("holds back each question's cost up front, so questions at the same time can't overspend", async () => {
    process.env.JARVIS_MONTHLY_CAP_USD = "2";
    const w = "00000000-0000-0000-0000-000000000003";
    // $2 a month covers one question's reserve, not two.
    const claims = await Promise.all([1, 2, 3].map(() => claimQuestion(w, "voice")));
    expect(claims.filter((c) => c.ok).length).toBe(1);
    const [row] = (await pg.current.query<{ cost_cents: string }>("select cost_cents::text from public.jarvis_questions where user_id = $1", [w])).rows;
    expect(Number(row.cost_cents)).toBe(RESERVE_CENTS);
    // When it finishes cheaply, the rest of the allowance comes back.
    const ok = claims.find((c) => c.ok) as { ok: true; id: string };
    await finishQuestion(ok.id, { status: "answered", costCents: 3, ms: 1 });
    expect((await claimQuestion(w, "voice")).ok).toBe(true);
  });
});
