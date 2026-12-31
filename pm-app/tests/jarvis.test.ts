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
      { name: "pay_bill", title: "Pay", description: "Pays", inputSchema: schema, writes: true, run: writeRan },
    ],
  };
});

import {
  askJarvis,
  callCeilingCents,
  costOf,
  isStatusReport,
  JarvisError,
  readAnswer,
  JARVIS_TOOLS,
  MAX_WRITES,
  safePath,
  spokenSoFar,
  MAX_QUESTION_CENTS,
  MAX_RESULT_CHARS,
  MAX_RESULTS_CHARS,
  MAX_TOKENS,
  MAX_TOOL_CALLS,
} from "@/lib/jarvis/brain";
import { clip, MAX_LISTEN_CENTS, MAX_SPOKEN_CHARS, SPEAK_CENTS_PER_CHAR, speak, transcribe } from "@/lib/jarvis/voice";
import { claimQuestion, finishQuestion, RESERVE_CENTS } from "@/lib/jarvis/limits";

type Block = Record<string, unknown>;
/** The parts of the SDK's message stream Jarvis uses: text as it's written, then the whole message. */
function streamed(message: () => Promise<{ content?: unknown } & Record<string, unknown>>) {
  const on: ((delta: string, sofar: string) => void)[] = [];
  return {
    on(_e: string, fn: (delta: string, sofar: string) => void) {
      on.push(fn);
    },
    async finalMessage() {
      const m = await message();
      const text = ((m.content as Block[]) ?? []).map((b) => (b.type === "text" ? String(b.text) : "")).join("");
      for (let i = 1; i <= text.length; i++) for (const fn of on) fn(text[i - 1], text.slice(0, i));
      return m;
    },
  };
}
type Reply = { stop_reason: string; content: Block[] };
/** A stand-in for Claude. count: what the token count says each call will be sent (by call number). */
function fakeClaude(replies: Reply[], usage = { input_tokens: 1000, output_tokens: 100 }, count: (n: number) => number = () => 1000) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        countTokens: vi.fn(async () => ({ input_tokens: count(calls.length) })),
        stream: vi.fn((req: Record<string, unknown>) =>
          streamed(async () => {
            calls.push(JSON.parse(JSON.stringify(req)));
            const r = replies.shift();
            if (!r) throw new Error("no more replies");
            return { ...r, usage };
          }),
        ),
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
  it("gets the read tools and the Today list's own changes, nothing else that writes", () => {
    expect(JARVIS_TOOLS.map((t) => t.name)).toEqual(["list_jobs", "get_job", "add_to_my_list"]);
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
    expect((calls[0].tools as { name: string }[]).map((t) => t.name)).not.toContain("pay_bill");
    expect(calls[0]).toMatchObject({ model: "claude-opus-5-5", tool_choice: { type: "auto" }, output_config: { effort: "low" }, speed: "fast", cache_control: { type: "ephemeral" } });
    // No server-side fallback: it could bill two models for one call, past the ceiling.
    expect(calls[0].fallbacks).toBeUndefined();
    // Claude is told the weekday, so "this week" means something.
    expect((calls[0].messages as { content: string }[])[0].content).toMatch(/^Today is (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \d{4}-\d\d-\d\d \(Alaska time\)/);
    // The lookup's result went back to Claude.
    const second = calls[1].messages as { role: string; content: Block[] }[];
    expect(second.at(-1)!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
  });

  it("refuses any other write tool even if Claude asks for one, and passes tool errors back", async () => {
    const { client, calls } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "w", name: "pay_bill", input: { title: "x" } },
          { type: "tool_use", id: "g", name: "get_job", input: { job: "zzz" } },
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "plain text answer" }] },
    ]);
    const a = await askJarvis("Pay that bill", ctx, client);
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
    const create = (client as unknown as { beta: { messages: { stream: ReturnType<typeof vi.fn> } } }).beta.messages.stream;
    const real = create.getMockImplementation()!;
    create.mockImplementation((req: Record<string, unknown>, opts?: unknown) => {
      if (calls.length === 1) {
        return streamed(async () => {
          calls.push(req);
          throw new Anthropic.APIConnectionError({ message: "connection lost" });
        });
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
      const usage = { cache_creation_input_tokens: tokens(req) + resent, output_tokens: 8000, speed: req.speed as string | undefined };
      spent += costOf(usage);
      const id = `c${create.mock.calls.length}`;
      return { stop_reason: "tool_use", usage, content: [1, 2, 3].map((k) => ({ type: "tool_use", id: `${id}-${k}`, name: "list_jobs", input: {} })) };
    });
    const err = await askJarvis("everything", ctx, { beta: { messages: { countTokens, stream: (req: never) => streamed(() => create(req)) } } } as never).catch((e) => e);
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
    // Fast mode is twice the price, in and out.
    expect(costOf({ input_tokens: 1_000_000, speed: "fast" })).toBeCloseTo(800);
    expect(callCeilingCents(1000, true)).toBeCloseTo(2 * callCeilingCents(1000));
    // A call's ceiling: every input token written to the cache, and a full reply.
    expect(callCeilingCents(1_000_000)).toBeCloseTo(500 + MAX_TOKENS * 0.002);
  });

  it("reads a broken or plain answer safely and keeps the spoken part to a minute", () => {
    expect(readAnswer("just words")).toEqual({ screen: "just words", spoken: "just words", open: "" });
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
});

describe("Jarvis quick answers", () => {
  it("answers from the snapshot in one call, and follows the conversation", async () => {
    const { client, calls } = fakeClaude([answer("s", "Tuesday, sir.")]);
    await askJarvis("And the framing?", ctx, client, { snapshot: 'get_my_list: {"x":1}', history: [{ question: "When is the pour?", answer: "Monday." }] });
    expect(calls.length).toBe(1);
    const content = (calls[0].messages as { content: string }[])[0].content;
    expect(content).toContain('get_my_list: {"x":1}');
    expect(content).toContain("Owner: When is the pour?\nYou: Monday.");
  });

  it("starts talking once the spoken part is complete, and only once", async () => {
    expect(spokenSoFar('{"spoken":"Half a sen')).toBeNull();
    expect(spokenSoFar('{"spoken":"He said \\"go\\".","scr')).toBe('He said "go".');
    const text = JSON.stringify({ spoken: "Framing starts Monday.", screen: "Framing: Dec 28", open: "" });
    const { client } = fakeClaude([{ stop_reason: "end_turn", content: [{ type: "text", text }] }]);
    const said = vi.fn();
    await askJarvis("When does framing start?", ctx, client, { onSpoken: said });
    expect(said.mock.calls).toEqual([["Framing starts Monday."]]);
  });

  it("takes longer, at normal speed, over the big questions", async () => {
    const { client, calls } = fakeClaude([answer("s", "Here it is.")]);
    await askJarvis("Give me an update for the week", ctx, client);
    expect(calls[0]).toMatchObject({ output_config: { effort: "medium" } });
    expect(calls[0].speed).toBeUndefined();
  });

  it("asks again at normal speed when fast mode is turned down, at no extra cost", async () => {
    const { client, calls } = fakeClaude([answer("s", "Done.")]);
    const stream = (client as unknown as { beta: { messages: { stream: ReturnType<typeof vi.fn> } } }).beta.messages.stream;
    const real = stream.getMockImplementation()!;
    stream.mockImplementationOnce(() =>
      streamed(async () => {
        throw new Anthropic.RateLimitError(429, undefined, "fast mode limit", new Headers());
      }),
    );
    stream.mockImplementation(real);
    const a = await askJarvis("When?", ctx, client);
    expect(calls.length).toBe(1);
    expect(calls[0].speed).toBeUndefined();
    expect(a.costCents).toBeCloseTo(costOf({ input_tokens: 1000, output_tokens: 100 }));
  });
});

describe("Jarvis and the Today list", () => {
  const add = (id: string, title: string): Block => ({ type: "tool_use", id, name: "add_to_my_list", input: { title } });
  beforeEach(() => {
    writeRan.mockReset();
    writeRan.mockImplementation(async (a: { title: string }) => ({ status: "added", item: { title: a.title, job: "Harbor View", planned_for: "2026-12-24" } }));
  });

  it("adds what he's told to and reports it from the tool's own result", async () => {
    const { client } = fakeClaude([{ stop_reason: "tool_use", content: [add("a", "Call Roland")] }, answer("Added", "Thursday it is.")]);
    const a = await askJarvis("Remind me to call Roland Thursday", ctx, client);
    expect(a.did).toEqual(["Added to your list: Call Roland (Harbor View, Thursday, 2026-12-24)"]);
  });

  it(`makes at most ${MAX_WRITES} changes a question`, async () => {
    const { client, calls } = fakeClaude([{ stop_reason: "tool_use", content: ["a", "b", "c", "d"].map((x) => add(x, x)) }, answer("s", "Three added.")]);
    const a = await askJarvis("Add these", ctx, client);
    expect(writeRan).toHaveBeenCalledTimes(MAX_WRITES);
    expect(a.did.length).toBe(MAX_WRITES);
    expect((calls[1].messages as { content: Block[] }[]).at(-1)!.content[3]).toMatchObject({ is_error: true });
  });

  it("says what was already done when the answer then fails", async () => {
    const { client } = fakeClaude([{ stop_reason: "tool_use", content: [add("a", "Call Roland")] }, { stop_reason: "refusal", content: [] }]);
    await expect(askJarvis("Remind me", ctx, client)).rejects.toThrow(/This part was done: Added to your list: Call Roland/);
  });

  it("opens only the app's own pages, and only ids he was shown", () => {
    const id = "00000000-0000-4000-8000-00000000000a";
    expect(safePath(`/projects/${id}/schedule`, ctx.origin, `x ${id} y`)).toBe(`/projects/${id}/schedule`);
    expect(safePath(`${ctx.origin}/bills`, ctx.origin, "")).toBe("/bills");
    for (const page of ["/list", "/list?show=waiting", "/wind"]) expect(safePath(page, ctx.origin, "")).toBe(page);
    expect(safePath(`/projects/${id}`, ctx.origin, "")).toBeNull();
    for (const bad of ["//evil.test", "https://evil.test/bills", "/auth/signout", "/files/1", "javascript:alert(1)", "/projects/../auth/signout"]) expect(safePath(bad, ctx.origin, "")).toBeNull();
  });
});

describe("Jarvis voice (ElevenLabs)", () => {
  beforeAll(() => {
    process.env.ELEVENLABS_API_KEY = "test-key";
    process.env.ELEVENLABS_VOICE_ID = "voice123";
  });

  it("tells running out of credits apart from a refused key", async () => {
    const why = (status: number, detail: unknown) => speak("Hello.", (async () => new Response(JSON.stringify({ detail }), { status })) as never).then(() => "", (e: Error) => e.message);
    expect(await why(401, { status: "quota_exceeded", message: "x" })).toMatch(/out of ElevenLabs voice credits/);
    expect(await why(402, { code: "insufficient_credits" })).toMatch(/out of ElevenLabs voice credits/);
    expect(await why(401, { status: "invalid_api_key", message: "Invalid API key" })).toMatch(/didn't accept Jarvis's key/);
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

  it("uses the quick voice model for quick answers, and the usual one if it's refused", async () => {
    const fetcher = vi.fn(async (_u: string, init: RequestInit) => (JSON.parse(init.body as string).model_id ? new Response("no", { status: 400 }) : new Response(new Uint8Array([1]), { status: 200 })));
    expect((await speak("Hello.", fetcher as never, { quick: true })).byteLength).toBe(1);
    expect(fetcher.mock.calls.map((c) => JSON.parse(c[1].body as string).model_id)).toEqual(["eleven_flash_v2_5", undefined]);
  });

  it("turns the recording into text, and explains failures", async () => {
    const ok = vi.fn(async () => Response.json({ text: " what's on today " }));
    expect(await transcribe(new Blob(["a"], { type: "audio/webm" }), ok as never)).toBe("what's on today");
    const busy = vi.fn(async () => new Response("slow down", { status: 429 }));
    await expect(transcribe(new Blob(["a"]), busy as never)).rejects.toThrow(/too busy right now/);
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
