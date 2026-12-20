// Jarvis morning briefing written by Claude: counted against Jarvis's limits like a
// question, and never says money out loud even if Claude slips.
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.ANTHROPIC_API_KEY = "test-key";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => {
  class Anthropic {
    beta = { messages: { create } };
  }
  return { default: Anthropic };
});

const { asAdmin } = await import("@/lib/local/db");
const { todaysBriefing } = await import("@/lib/jarvis/briefing");

const MON_8AM = new Date("2026-12-21T17:00:00Z");

describe("briefing written by Claude", () => {
  let owner = "";
  beforeAll(async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 })); // weather offline
    const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ('owner@example.com') returning id"));
    owner = rows[0].id;
    await asAdmin((db) => db.query("update public.profiles set role = 'owner' where id = $1", [owner]));
  }, 60000);

  it("keeps dollar figures off the spoken script and records the cost", async () => {
    create.mockResolvedValueOnce({
      stop_reason: "end_turn",
      usage: { input_tokens: 2000, output_tokens: 300 },
      content: [{ type: "text", text: "Good morning, sir. Drywall starts at Hillside Duplex today. Spending is at $412,000 so far. Shall we begin?" }],
    });
    const b = await todaysBriefing(owner, { now: MON_8AM });
    expect(b.script).toContain("Drywall starts at Hillside Duplex today.");
    expect(b.script).not.toMatch(/\$|412/);
    const req = create.mock.calls[0][0];
    expect(req).toMatchObject({ fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
    const q = await asAdmin((db) => db.query<{ how: string; status: string; cost_cents: number }>("select how, status, cost_cents from public.jarvis_questions where user_id = $1", [owner]));
    expect(q.rows).toHaveLength(1);
    expect(q.rows[0]).toMatchObject({ how: "briefing", status: "answered" });
    expect(Number(q.rows[0].cost_cents)).toBeGreaterThan(0);
  });

  it("falls back to the plain script if Claude fails", async () => {
    create.mockRejectedValueOnce(new Error("overloaded"));
    const b = await todaysBriefing(owner, { now: MON_8AM, fresh: true });
    expect(b.script).toContain("couldn't reach the weather service");
  });
});
