// Jarvis: speech helpers, owner-only history, and the brain's lookup loop
// (with a stand-in for Claude, so no API key or money is needed).
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.ANTHROPIC_API_KEY = "test-key";

// A fake Claude: first asks for list_jobs, then answers with what it got back.
const calls: { messages: unknown[]; tools: { name: string }[] }[] = [];
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error {}
  class Anthropic {
    static APIError = APIError;
    static AuthenticationError = class extends APIError {};
    static PermissionDeniedError = class extends APIError {};
    static RateLimitError = class extends APIError {};
    static APIConnectionError = class extends APIError {};
    beta = {
      messages: {
        create: async (req: { messages: { role: string; content: unknown }[]; tools: { name: string }[] }) => {
          calls.push({ messages: structuredClone(req.messages), tools: req.tools });
          const last = req.messages[req.messages.length - 1];
          if (Array.isArray(last.content) && (last.content as { type: string }[])[0]?.type === "tool_result") {
            const r = (last.content as { content: string }[])[0].content;
            return { stop_reason: "end_turn", content: [{ type: "text", text: `You have ${JSON.parse(r).jobs.length} job, sir.` }] };
          }
          return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "list_jobs", input: {} }] };
        },
      },
    };
  }
  return { default: Anthropic };
});

const { asAdmin } = await import("@/lib/local/db");
const { ask, JARVIS_TOOLS } = await import("@/lib/jarvis/brain");
const { loadHistory, saveTurns, clearHistory } = await import("@/lib/jarvis/history");
const { sentences, forSpeech, readPage, STOP_WORDS } = await import("@/lib/jarvis/speech");

let owner = "";
let crew = "";
let jobId = "";

async function newUser(email: string, role: string): Promise<string> {
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]));
  await asAdmin((db) => db.query("update public.profiles set role = $2 where id = $1", [rows[0].id, role]));
  return rows[0].id;
}

beforeAll(async () => {
  owner = await newUser("owner@example.com", "owner");
  crew = await newUser("crew@example.com", "crew");
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into public.projects (name, status) values ('Lakeview Fourplex', 'active') returning id"));
  jobId = rows[0].id;
}, 60000);

describe("speaking", () => {
  it("drops markdown and links", () => {
    expect(forSpeech("**Lakeview Fourplex** is [here](https://x.y/z) - see https://a.b")).toBe("Lakeview Fourplex is here - see");
  });
  it("splits into sentences without breaking Mr. or dollars", () => {
    const s = sentences("Good morning, Mr. Fuller. Lakeview Fourplex is at $1.2 million. That is $150.25 per square foot. Shall we?", 20);
    expect(s[0]).toBe("Good morning, Mr. Fuller.");
    expect(s.join(" ")).toContain("$1.2 million.");
    expect(s.length).toBe(3); // the short "Shall we?" joins the sentence before it
  });
  it("hears stop words only when said on their own", () => {
    expect(STOP_WORDS.test("Stand by")).toBe(true);
    expect(STOP_WORDS.test("That's enough, Jarvis.")).toBe(true);
    expect(STOP_WORDS.test("stop the framing sub")).toBe(false);
  });
  it("knows which page and job", () => {
    expect(readPage(`/projects/${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}/budget?x=1`)).toMatchObject({ tab: "budget" });
    expect(readPage("/bills").area).toMatch(/Bills/);
    expect(readPage("/projects/new").jobId).toBeNull();
  });
});

describe("the brain", () => {
  it("only gets read-only lookups", () => {
    expect(JARVIS_TOOLS.length).toBeGreaterThan(5);
    expect(JARVIS_TOOLS.some((t) => t.writes)).toBe(false);
  });
  it("looks things up as the owner and answers from the result", async () => {
    calls.length = 0;
    const r = await ask("How many jobs?", [{ role: "assistant", content: "stray" }, { role: "user", content: "Hello" }, { role: "assistant", content: "Good day, sir." }], `/projects/${jobId}/budget`, { userId: owner, origin: "https://jobs.example.com", who: "Owner" });
    expect(r).toEqual({ text: "You have 1 job, sir.", tools: ["list_jobs"] });
    const first = calls[0].messages as { role: string; content: unknown }[];
    expect(first[0]).toEqual({ role: "user", content: "Hello" }); // a leading assistant turn is dropped
    const sys = first[first.length - 1];
    expect(sys.role).toBe("system");
    expect(String(sys.content)).toContain("Lakeview Fourplex");
    expect(String(sys.content)).toContain("budget tab");
  });
});

describe("history", () => {
  it("keeps each owner's conversation, in order, and clears it", async () => {
    await saveTurns(owner, "/today", [
      { role: "user", content: "Question" },
      { role: "assistant", content: "Answer", tools: ["get_my_list"] },
    ]);
    const h = await loadHistory(owner);
    expect(h.map((t) => t.content)).toEqual(["Question", "Answer"]);
    expect(h[1].tools).toEqual(["get_my_list"]);
    await clearHistory(owner);
    expect(await loadHistory(owner)).toEqual([]);
  });
  it("is closed to crew", async () => {
    await expect(saveTurns(crew, null, [{ role: "user", content: "hi" }])).rejects.toThrow();
  });
});
