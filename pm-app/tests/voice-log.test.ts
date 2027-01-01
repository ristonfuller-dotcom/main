// Daily log by voice: the write-up (only what was said, never losing the words), and saving
// (added to the day's log, safe to send twice, staff only).
import { beforeAll, describe, expect, it, vi } from "vitest";
import { cutOff, logDay, MAX_LOG_BYTES, retryIn, type Take } from "@/lib/voice-log";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
const { asAdmin, asUser } = await import("@/lib/local/db");
const { draftLog, readDraft } = await import("@/lib/jarvis/log-draft");
const { MAX_QUESTION_CENTS } = await import("@/lib/jarvis/brain");
const { RESERVE_CENTS } = await import("@/lib/jarvis/limits");
const { listenCents } = await import("@/lib/jarvis/voice");

const day = "2026-12-30";
const good = { day, weather: "Clear", temp_f: 12, crew_count: 6, work_done: "Framers finished the second floor walls.", issues: "", check: [] };

describe("the write-up", () => {
  const about = { day, job: "Hyer Spur", subs: ["Viking Ironworks"], tasks: ["Set trusses"] };
  const claude = (reply: () => Promise<unknown>) => {
    const stream = vi.fn((req: unknown) => ({ finalMessage: reply, req }));
    return { stream, client: { beta: { messages: { countTokens: async () => ({ input_tokens: 900 }), stream } } } as never };
  };
  const says = (o: unknown, stop = "end_turn") => async () => ({ stop_reason: stop, content: [{ type: "text", text: JSON.stringify(o) }], usage: { input_tokens: 1000, output_tokens: 300 } });

  it("fills the boxes, with the job's own names to spell from", async () => {
    const c = claude(says(good));
    const r = await draftLog("clear twelve degrees six guys...", about, c.client);
    expect(r.written.draft).toEqual({ log_date: day, weather: "Clear", temp_f: "12", crew_count: "6", work_done: good.work_done, issues: "" });
    expect(r.costCents).toBeCloseTo(1, 1);
    expect(JSON.stringify(c.stream.mock.calls[0])).toContain("Viking Ironworks");
  });

  it("gives his own words back when Claude fails, stops early or returns nothing", async () => {
    const bad = [says(good, "refusal"), says(good, "max_tokens"), says({ ...good, weather: "", temp_f: null, crew_count: null, work_done: " " }), async () => { throw new Error("down"); }];
    for (const reply of bad) {
      const r = await draftLog("we poured the slab", about, claude(reply as () => Promise<unknown>).client);
      expect(r.written.draft.work_done).toBe("we poured the slab");
      expect(r.written.draft.log_date).toBe(day);
      expect(r.written.check).toHaveLength(1);
      expect(r.error).toBeTruthy();
    }
  });

  it("leaves impossible numbers blank and only takes a sensible day", () => {
    const d = readDraft(JSON.stringify({ ...good, day: "2027-01-05", temp_f: 900, crew_count: -2 }), "x", day)!.draft;
    expect(d).toMatchObject({ log_date: day, temp_f: "", crew_count: "" });
    expect(logDay("2026-12-29", day)).toBe("2026-12-29");
    expect(logDay("2026-11-01", day)).toBe(day);
    expect(logDay("2026-13-45", day)).toBe(day);
  });

  it("can't cost more than what is held back for it", () => {
    const longest = (MAX_LOG_BYTES * 8) / 16000; // seconds, at the lowest quality anyone records in
    expect(MAX_QUESTION_CENTS + listenCents(longest)).toBeLessThanOrEqual(RESERVE_CENTS);
  });
});

describe("a recording on the phone", () => {
  it("counts as cut off once it goes quiet, not while it runs", () => {
    const t = { state: "recording", beat: 100_000 } as Take;
    expect(cutOff(t, 102_000)).toBe(false);
    expect(cutOff(t, 120_000)).toBe(true);
    expect(cutOff({ ...t, state: "draft" }, 120_000)).toBe(false);
  });
  it("waits longer between tries, up to two minutes", () => {
    expect([0, 1, 2, 9].map(retryIn)).toEqual([5000, 10000, 20000, 120000]);
  });
});

describe("saving", () => {
  let owner = "", sub = "", job = "";
  const one = async <T,>(sql: string, p: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, p))).rows[0];
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const save = (uid: string, n: number, work: string | null, more: { crew?: number; weather?: string } = {}) =>
    asUser(uid, async (tx) => (await tx.query<{ log_id: string; already: boolean }>(
      "select * from public.save_voice_log($1, $2, $3, $4, null, $5, $6, '', 'heard')", [id(n), job, day, more.weather ?? "", more.crew ?? null, work])).rows[0]);
  const log = () => one<{ work_done: string; crew_count: number; weather: string }>("select * from public.daily_logs where project_id = $1", [job]);

  beforeAll(async () => {
    const user = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;
    owner = await user("owner@example.com");
    sub = await user("sub@example.com");
    await one("update public.profiles set role = 'owner' where id = $1", [owner]);
    job = (await one<{ id: string }>("insert into public.projects (name, status) values ('Duplex', 'active') returning id")).id;
    await one("insert into public.daily_logs (project_id, log_date, weather, crew_count, work_done) values ($1, $2, 'Snow', 4, 'Typed line.')", [job, day]);
  }, 60000);

  it("adds to the day's log and leaves what wasn't said alone", async () => {
    expect((await save(owner, 1, "Set trusses.")).already).toBe(false);
    expect(await log()).toMatchObject({ work_done: "Typed line.\nSet trusses.", crew_count: 4, weather: "Snow" });
  });
  it("doesn't add the same recording twice", async () => {
    expect((await save(owner, 1, "Set trusses.")).already).toBe(true);
    expect((await log()).work_done).toBe("Typed line.\nSet trusses.");
  });
  it("adds a second recording, with a new crew count", async () => {
    await save(owner, 2, "Sheathed the roof.", { crew: 7 });
    expect(await log()).toMatchObject({ work_done: "Typed line.\nSet trusses.\nSheathed the roof.", crew_count: 7, weather: "Snow" });
  });
  it("refuses an empty log, and anyone who isn't staff", async () => {
    await expect(save(owner, 3, " ")).rejects.toThrow(/empty/);
    await expect(save(sub, 4, "Hi")).rejects.toThrow();
    const seen = await asUser(sub, async (tx) => (await tx.query("select * from public.daily_log_voice")).rows);
    expect(seen).toHaveLength(0);
  });
});
