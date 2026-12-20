// Talk to Jarvis: the money rule, the answer loop (read-only lookups, at most 4),
// the ElevenLabs calls, and the daily and monthly limits.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const { pg, writeRan, readRan } = vi.hoisted(() => ({
  pg: { current: null as unknown as PGlite },
  writeRan: vi.fn(),
  readRan: vi.fn(async (args: Record<string, unknown>) => ({ jobs: [{ name: "Harbor View", status: "done", args }] })),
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

import { asksAboutMoney, hasDollarFigure, speakableAnswer } from "@/lib/jarvis/money";
import { askJarvis, costOf, JarvisError, readAnswer, READ_TOOLS, MAX_TOOL_CALLS } from "@/lib/jarvis/brain";
import { speak, transcribe } from "@/lib/jarvis/voice";
import { claimQuestion, finishQuestion, RESERVE_CENTS } from "@/lib/jarvis/limits";

describe("Jarvis money rule", () => {
  it("knows when the owner asked about money", () => {
    expect(asksAboutMoney("How much have we spent on Harbor View?")).toBe(true);
    expect(asksAboutMoney("What's the budget on job 12?")).toBe(true);
    expect(asksAboutMoney("what's the $/sf on fourplexes")).toBe(true);
    expect(asksAboutMoney("What's on my list today?")).toBe(false);
    expect(asksAboutMoney("When does framing start at Birch Cove?")).toBe(false);
  });

  it("never says dollar figures out loud unless asked", () => {
    const said = "Harbor View is done. It came in at $2,946,427.47, about $184.15 per square foot, and 12 thousand dollars over.";
    const out = speakableAnswer(said, "How's Harbor View doing?");
    expect(hasDollarFigure(out)).toBe(false);
    expect(out).toBe("Harbor View is done. The numbers are on screen.");
    expect(speakableAnswer("Spent $1.2M so far.", "What's on today?")).toBe("The numbers are on screen.");
    // Figures said without a dollar sign are money too.
    for (const s of ["It came in at 2.9 million.", "That's about 184 a square foot.", "Twelve thousand over budget.", "Eighteen hundred dollars is due."]) {
      expect(speakableAnswer(`Framing is done. ${s}`, "How's it going?")).toBe("Framing is done. The numbers are on screen.");
    }
    // Numbers that aren't money stay.
    expect(speakableAnswer("It's 4,000 square feet with 3 units.", "How big is it?")).toBe("It's 4,000 square feet with 3 units.");
    for (const s of ["We poured 12,000 gallons of water.", "Framing starts in 2027.", "Twelve thousand square feet across 3 buildings."]) {
      expect(speakableAnswer(s, "What happened today?")).toBe(s);
    }
  });

  it("doesn't take ordinary words as asking about money", () => {
    const said = "There's $12,500 left on that.";
    for (const q of ["How much concrete is left?", "Is Bill on site?", "What's the balance of the week look like?", "Do not say dollar amounts. What's over budget?", "Don't read the numbers, how are costs?"]) {
      expect(asksAboutMoney(q)).toBe(false);
      expect(speakableAnswer(said, q)).toBe("The numbers are on screen.");
    }
    // Time questions, and "don't" typed with a phone's curly apostrophe.
    for (const q of ["How much time did we spend on framing?", "How are costs? Don’t read the numbers."]) {
      expect(asksAboutMoney(q)).toBe(false);
      expect(speakableAnswer(said, q)).toBe("The numbers are on screen.");
    }
    expect(asksAboutMoney("How much have we spent on Harbor View?")).toBe(true);
    expect(asksAboutMoney("How much did the roof cost?")).toBe(true);
    expect(asksAboutMoney("What bills are due this week?")).toBe(true);
  });

  it("catches spelled-out, USD and short figures", () => {
    for (const s of [
      "The repair is twelve thousand dollars.",
      "It's 12,500 USD.",
      "Roughly 12k on that.",
      "Fifty cents a foot.",
      "The roofing bid came in at twelve thousand.",
      "Northern quoted forty two.",
      "That's 12,500 left.",
    ]) {
      expect(speakableAnswer(s, "What needs attention?")).toBe("The numbers are on screen.");
    }
  });

  it("says the figures when the owner asked about money", () => {
    const said = "You've spent $2,946,427 on Harbor View.";
    expect(speakableAnswer(said, "How much did Harbor View cost?")).toBe(said);
  });

  it("leaves answers without money alone", () => {
    expect(speakableAnswer("Framing starts Monday, the 22nd.", "When does framing start?")).toBe("Framing starts Monday, the 22nd.");
  });
});

type Block = Record<string, unknown>;
function fakeClaude(replies: { stop_reason: string; content: Block[] }[]) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: vi.fn(async (req: Record<string, unknown>) => {
          calls.push(JSON.parse(JSON.stringify(req)));
          const r = replies.shift();
          if (!r) throw new Error("no more replies");
          return { ...r, usage: { input_tokens: 1000, output_tokens: 100 } };
        }),
      },
    },
  };
  return { client: client as never, calls };
}
const ctx = { userId: "u1", origin: "https://jobs.example.test" };

describe("Jarvis answers", () => {
  it("only gets the read-only tools", () => {
    expect(READ_TOOLS.map((t) => t.name)).toEqual(["list_jobs", "get_job"]);
  });

  it("looks things up, then answers in two parts", async () => {
    const { client, calls } = fakeClaude([
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "list_jobs", input: { status: "all" } }] },
      { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ screen: "Harbor View: done", spoken: "Harbor View is done." }) }] },
    ]);
    const a = await askJarvis("How's Harbor View?", ctx, client);
    expect(a).toMatchObject({ screen: "Harbor View: done", spoken: "Harbor View is done.", tools: ["list_jobs"] });
    expect(a.costCents).toBeGreaterThan(0);
    expect(readRan).toHaveBeenCalledWith({ status: "all" });
    // The tools Claude was offered never include one that writes.
    expect((calls[0].tools as { name: string }[]).map((t) => t.name)).not.toContain("add_to_my_list");
    expect(calls[0].model).toBe("claude-opus-5-5");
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

  it(`stops after ${MAX_TOOL_CALLS} lookups`, async () => {
    const loop = { stop_reason: "tool_use", content: [{ type: "tool_use", id: "x", name: "list_jobs", input: {} }] };
    const { client } = fakeClaude([loop, loop, loop, loop, loop, loop, loop].map((l, i) => ({ ...l, content: [{ ...l.content[0], id: `x${i}` }] })));
    readRan.mockClear();
    await expect(askJarvis("loop forever", ctx, client)).rejects.toThrow(/too many lookups/);
    expect(readRan).toHaveBeenCalledTimes(MAX_TOOL_CALLS);
  });

  it("keeps what a failed question already cost", async () => {
    const { client } = fakeClaude([
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "list_jobs", input: {} }] },
      { stop_reason: "refusal", content: [] },
    ]);
    const err = await askJarvis("?", ctx, client).catch((e) => e);
    expect(err).toBeInstanceOf(JarvisError);
    // Two Claude calls were made and paid for before the refusal.
    expect(err.costCents).toBeCloseTo(2 * costOf({ input_tokens: 1000, output_tokens: 100 }));
  });

  it("stops looking things up once a question has cost too much", async () => {
    const loop = { stop_reason: "tool_use", content: [{ type: "tool_use", id: "x", name: "list_jobs", input: {} }] };
    const big = { beta: { messages: { create: vi.fn(async () => ({ ...loop, usage: { input_tokens: 60_000, output_tokens: 1000 } })) } } };
    const err = await askJarvis("?", ctx, big as never).catch((e) => e);
    expect(err.message).toMatch(/too much looking up/);
    expect(big.beta.messages.create).toHaveBeenCalledTimes(2);
  });

  it("says no when Claude declines", async () => {
    const { client } = fakeClaude([{ stop_reason: "refusal", content: [] }]);
    await expect(askJarvis("?", ctx, client)).rejects.toThrow(/declined/);
  });

  it("reads a broken or plain answer safely and keeps the spoken part short", () => {
    expect(readAnswer("just words")).toEqual({ screen: "just words", spoken: "just words" });
    expect(readAnswer(JSON.stringify({ screen: "s", spoken: "x".repeat(900) })).spoken.length).toBe(400);
  });
});

describe("Jarvis voice (ElevenLabs)", () => {
  beforeAll(() => {
    process.env.ELEVENLABS_API_KEY = "test-key";
    process.env.ELEVENLABS_VOICE_ID = "voice123";
  });

  it("speaks in the Jarvis voice, at most 400 characters", async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const out = await speak("y".repeat(1000), fetcher as never);
    expect(out.byteLength).toBe(3);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/text-to-speech/voice123");
    expect((init.headers as Record<string, string>)["xi-api-key"]).toBe("test-key");
    expect(JSON.parse(init.body as string).text.length).toBe(400);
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
    if (!c.ok) throw new Error("expected a claim");
    await finishQuestion(c.id, { question: "q", answer: "a", spoken: "s", tools: ["list_jobs"], status: "answered", costCents: 100.456, ms: 5 });
    const [row] = (await pg.current.query<{ cost_cents: string; tools: string[]; status: string }>("select cost_cents::text, tools, status from public.jarvis_questions where id = $1", [c.id])).rows;
    expect(row).toEqual({ cost_cents: "100.46", tools: ["list_jobs"], status: "answered" });
    expect(await claimQuestion(v, "typed")).toMatchObject({ ok: false, reason: expect.stringMatching(/spending cap/) });
  });

  it("holds back each question's cost up front, so questions at the same time can't overspend", async () => {
    process.env.JARVIS_MONTHLY_CAP_USD = "1";
    const w = "00000000-0000-0000-0000-000000000003";
    // $1 a month covers one question's reserve, not two.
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
