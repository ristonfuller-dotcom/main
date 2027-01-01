// Draft bid packages from the plans: the checks on Claude's answer, the money hold, and
// turning ticked trades into draft packages. Made-up plans only.
import { readScopeText } from "@/lib/scope-start";
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.ANTHROPIC_API_KEY = "test-key";

import Anthropic from "@anthropic-ai/sdk";
import { itemLine, needsLook, newLabels, packageText, readPlanResult } from "@/lib/plan-scopes";
import { asAdmin, asUser } from "@/lib/local/db";
import { clearStale, PLAN_HOLD_CENTS, runPlanRead, startPlanRead, type PlanClient } from "@/lib/plan-reader";
import { summarizeJob } from "@/lib/cost-history";
import { missingTrades, pastCosts, pastItems } from "@/lib/plan-history";
import { makePackages, type PlanPick } from "@/lib/plan-make";

const item = (o: Record<string, unknown> = {}) => ({ text: "New windows, type A", sheets: ["A2.01"], quantity: "", basis: "none", checklist: false, ...o });
const answer = (items: unknown[] = [item()], more: Record<string, unknown> = {}) => ({
  sheets: [{ file: 1, page: 4, number: "A2.01", title: "Elevations", readable: "yes" }],
  missing: [],
  questions: [],
  trades: [{ trade: "windows", title: "x", summary: "Windows.", items, gaps: [] }],
  ...more,
});
const only = (o: Record<string, unknown>) => readPlanResult(answer([item(o)]), 1).trades[0].items[0];

describe("checking the drafts", () => {
  it("uses the app's own trade names and order, and joins a trade listed twice", () => {
    const r = readPlanResult(answer([], { trades: ["Painting", "Demolition", "siding", "SIDING"].map((trade) => ({ trade, title: "Mine", summary: "", items: [item()], gaps: [] })) }), 1);
    expect(r.trades.map((t) => [t.trade, t.title, t.items.length])).toEqual([["Demolition", "Mine", 1], ["Siding", "Siding and exterior trim", 2], ["Painting", "Painting", 1]]);
  });
  it("flags a sheet that isn't in the set instead of passing it on", () => {
    const i = only({ sheets: ["a2.01", "S1.01"] });
    expect(i).toMatchObject({ sheets: ["A2.01"], unknownSheets: ["S1.01"] });
    expect(needsLook(i)).toBe(false);
    expect(needsLook(only({ sheets: ["S1.01"] }))).toBe(true);
    expect(itemLine(only({ sheets: ["S1.01"] }))).not.toContain("S1.01");
  });
  it("never keeps a number the plans don't back up", () => {
    const i = only({ basis: "not_shown", quantity: "40 sf" });
    expect(i.quantity).toBe("");
    expect(itemLine(i)).toBe("New windows, type A (A2.01)");
    expect(only({ basis: "printed", quantity: "" }).basis).toBe("not_shown");
    expect(only({ basis: "guess", quantity: "9" })).toMatchObject({ basis: "not_shown", quantity: "" });
  });
  it("says when a number was counted rather than printed", () => {
    expect(itemLine(only({ basis: "printed", quantity: "12 windows" }))).toBe("New windows, type A: 12 windows (A2.01)");
    expect(itemLine(only({ basis: "counted", quantity: "12 windows" }))).toContain("12 windows, counted, please confirm");
  });
  it("keeps the rolled-up detail and notes, and only sizes with a sheet behind them", () => {
    const sizes = [{ text: "New area 900 sf.", sheets: ["a2.01"] }, { text: "Roof 700 sf", sheets: ["S9"] }];
    const trades = ["Siding", "siding"].map((trade, i) => ({ trade, title: "", summary: "", items: [item({ detail: ["Soffit (A2.01)"] })], notes: ["Verify on site.", `Note ${i}`], gaps: [] }));
    const r = readPlanResult(answer([], { sizes, trades }), 1);
    expect(r.sizes).toEqual(["New area 900 sf (A2.01)"]);
    expect(r.trades[0].notes).toEqual(["Verify on site", "Note 0", "Note 1"]);
    expect(r.trades[0].items[0].detail).toEqual(["Soffit (A2.01)"]);
    expect(itemLine(r.trades[0].items[0])).not.toContain("Soffit");
  });
  it("drops sheets that point at a file that wasn't sent, and survives rubbish", () => {
    expect(readPlanResult(answer([item()], { sheets: [{ file: 2, page: 1, number: "A2.01", title: "", readable: "yes" }] }), 1).sheets).toEqual([]);
    expect(readPlanResult("nope", 1)).toEqual({ sizes: [], sheets: [], missing: [], questions: [], trades: [] });
    expect(readPlanResult({ trades: [null, { trade: "Siding", items: "x" }] }, 1).trades).toEqual([]);
  });
  it("writes the package text and doesn't repeat checklist items", () => {
    expect(packageText({ summary: "Two walls.", gaps: ["Paint color"], notes: "Verify on site", sizes: "New area 900 sf (A1)" })).toBe("Two walls.\n\nBuilding sizes on the plans: New area 900 sf (A1)\n\nThe sheet numbers in the scope are where it is on the plans. Measure your own quantities unless one is given.\n\nNotes: Verify on site\n\nNot shown on the plans:\n- Paint color");
    expect(packageText({ summary: "Two walls.", gaps: [], fromPlans: false })).toBe("Two walls.");
    expect(newLabels(["Stairs"], ["stairs", "Set the beams", "Set the beams."])).toEqual(["Set the beams"]);
  });
});

describe("past jobs", () => {
  const job = (id: string, name: string, status: string, buildingType: string, rows: [string, number][], squareFeet: number | null = 1000) =>
    summarizeJob({ id, name, status, buildingType, squareFeet, units: null, rows: rows.map(([label, amount]) => ({ label, amount })) });
  const homes = job("a", "Lakeside", "done", "Multifamily", [["Plumbing & HVAC", 25_000], ["Paving", 4_000], ["Land & Closing", 9_000]]);
  const shop = job("b", "Ridgeline", "active", "Shop / garage", [["Plumbing", 5_000], ["Rough Carpentry", 9_000], ["Lumber", 8_000], ["Contingency", 500]], null);

  it("shows each past job's cost under its own name, the same kind of building first", () => {
    expect(pastCosts("Plumbing", [homes, shop], "Commercial office")).toEqual([
      { jobId: "b", job: "Ridgeline", buildingType: "Shop / garage", building: true, lines: [{ name: "Plumbing", amount: 5_000, perSf: null }] },
      { jobId: "a", job: "Lakeside", buildingType: "Multifamily", building: false, lines: [{ name: "Plumbing and HVAC", amount: 25_000, perSf: 25 }] },
    ]);
    expect(pastCosts("framing", [shop])[0].lines.map((l) => l.name)).toEqual(["Rough Carpentry", "Lumber and materials"]);
    expect(pastCosts("Demolition", [homes, shop])).toEqual([]);
  });
  it("names trades past jobs paid for that this job doesn't have", () => {
    expect(missingTrades(["plumbing", "Framing"], [homes, shop]).map((t) => [t.trade, t.jobs])).toEqual([["Mechanical", ["Lakeside"]], ["Paving", ["Lakeside"]]]);
  });
  it("offers past lines the draft leaves out, the last job's first, without another job's plan lines or the old stock list", () => {
    const pack = (j: string, labels: string[], trade = "Roofing") => ({ trade, title: "Roof", job: j, labels });
    const past = [pack("Lakeside", ["Snow guards", "Get your own permit", "Roof hatch", "2 roof drains (A1.02)"]), pack("Ridgeline", ["snow guards.", "Heat cable"]), pack("Older", ["Permits and inspections for this trade", "All materials", "Cleanup and haul-off of your debris", "Equipment and lifts", "One-year warranty", "Flashings"]), pack("Ridgeline", ["Dock seals"], "Siding")];
    expect(pastItems("Roofing", ["New roof hatch over the stair"], past)).toEqual([{ label: "Snow guards", jobs: ["Lakeside", "Ridgeline"], last: true }, { label: "Get your own permit", jobs: ["Lakeside"], last: true }, { label: "Heat cable", jobs: ["Ridgeline"], last: false }]);
  });
});

const ids = { owner: "", sub: "", client: "", job: "" };
const one = async <T,>(sql: string, p: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, p))).rows[0];

beforeAll(async () => {
  ids.owner = (await one<{ id: string }>("insert into auth.users (email) values ('owner@example.com') returning id")).id;
  await asAdmin((db) => db.query("update public.profiles set role = 'owner' where id = $1", [ids.owner]));
  ids.client = (await one<{ id: string }>("insert into auth.users (email) values ('someone@example.com') returning id")).id;
  ids.job = (await one<{ id: string }>("insert into public.projects (name) values ('Example Shop') returning id")).id;
  ids.sub = (await one<{ id: string }>("insert into public.subs (name, trade) values ('Clear View', 'Windows') returning id")).id;
}, 60000);

const plan = [new File(["%PDF"], "plans.pdf", { type: "application/pdf" })];
const fake = (reply: unknown) => {
  const calls = { stream: vi.fn(), del: vi.fn(async () => ({})) };
  const client = {
    files: { upload: async () => ({ id: "file_1" }), delete: calls.del },
    messages: {
      stream: (...a: unknown[]) => {
        calls.stream(...a);
        return { finalMessage: async () => { if (reply instanceof Error) throw reply; return reply; } };
      },
    },
  } as unknown as PlanClient;
  return { client, calls };
};
const message = (o: Record<string, unknown> = {}) => ({ stop_reason: "end_turn", usage: { input_tokens: 47_000, output_tokens: 20_000 }, content: [{ type: "text", text: JSON.stringify(answer()) }], ...o });
const begin = async () => {
  const s = await startPlanRead(ids.owner, ids.job, [{ id: "d1", name: "plans.pdf" }]);
  if (!s.ok) throw new Error(s.reason);
  return s;
};
const row = (id: string) => one<{ status: string; error: string | null; cost_cents: number; result: { trades: unknown[] } | null }>("select status, error, cost_cents, result from public.plan_reads where id = $1", [id]);
const spent = (id: string) => one<{ status: string; cost_cents: number }>("select status, cost_cents from public.jarvis_questions where id = $1", [id]);

describe("reading the plans", () => {
  it("holds the worst case, allows one reading at a time, then records the real cost", async () => {
    const s = await begin();
    expect(Number((await spent(s.questionId)).cost_cents)).toBe(PLAN_HOLD_CENTS);
    expect(await startPlanRead(ids.owner, ids.job, [])).toMatchObject({ ok: false, reason: expect.stringMatching(/already being read/) });
    const { client, calls } = fake(message());
    await runPlanRead(s, "Example Shop", plan, client);
    expect(await row(s.id)).toMatchObject({ status: "ready", error: null });
    // 47,000 in at $4 and 20,000 out at $20 a million.
    expect(Number((await spent(s.questionId)).cost_cents)).toBeCloseTo(58.8, 1);
    expect(calls.stream.mock.calls[0][1]).toMatchObject({ maxRetries: 0 });
    expect(calls.del).toHaveBeenCalledWith("file_1");
  });
  it("shows why it failed, and only charges for what may have run", async () => {
    let s = await begin();
    await runPlanRead(s, "Example Shop", plan, fake(new Anthropic.BadRequestError(400, {}, "too many pages", new Headers())).client);
    expect(await row(s.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/couldn't open those plans/) });
    expect(Number((await spent(s.questionId)).cost_cents)).toBe(0);
    const refuse = async (message: string) => {
      const r = await begin();
      await runPlanRead(r, "Example Shop", plan, fake(new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message } }, undefined, new Headers())).client);
      return (await row(r.id)).error;
    };
    expect(await refuse("Your credit balance is too low to access the Anthropic API.")).toMatch(/out of credit/);
    expect(await refuse("The PDF is password protected.")).toMatch(/Anthropic's reason: The PDF is password protected/);
    s = await begin();
    await runPlanRead(s, "Example Shop", plan, fake(new Anthropic.APIConnectionError({ message: "lost" })).client);
    expect(Number((await spent(s.questionId)).cost_cents)).toBe(PLAN_HOLD_CENTS);
    s = await begin();
    await runPlanRead(s, "Example Shop", plan, fake(message({ stop_reason: "max_tokens" })).client);
    expect(await row(s.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/too much for one reading/) });
  });
  it("won't start without room under the monthly cap, and leaves nothing behind", async () => {
    await asAdmin((db) => db.query("insert into public.jarvis_questions (user_id, how, cost_cents) values ($1, 'typed', 1200)", [ids.owner]));
    expect(await startPlanRead(ids.owner, ids.job, [])).toMatchObject({ ok: false, reason: expect.stringMatching(/monthly AI cap/) });
    expect(await one("select 1 from public.plan_reads where status = 'reading'")).toBeUndefined();
    await asAdmin((db) => db.query("delete from public.jarvis_questions"));
  });
  it("gives up on a reading an app restart cut off", async () => {
    const s = await begin();
    await clearStale(ids.job);
    expect((await row(s.id)).status).toBe("reading");
    await asAdmin((db) => db.query("update public.plan_reads set created_at = now() - interval '31 minutes' where id = $1", [s.id]));
    await clearStale(ids.job);
    expect(await row(s.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/cut off/) });
  });
});

describe("making draft packages", () => {
  const pick = (o: Partial<PlanPick> = {}): PlanPick => ({ trade: "Windows", title: "Windows and exterior doors (supply)", summary: "Windows.", items: ["New windows (A2.01)"], gaps: [], ...o });
  const opts = { bidDue: "2027-01-15", invite: true };
  const ready = async () => (await one<{ id: string }>("insert into public.plan_reads (project_id, status, result) values ($1, 'ready', '{}') returning id", [ids.job])).id;
  const scope = (trade: string) => one<{ id: string; status: string; description: string; sent: number; items: string[] }>(
    `select s.id, s.status, s.description, (select count(*)::int from scope_invites i where i.scope_id = s.id and i.sent_at is not null) as sent,
            (select array_agg(label order by sort) from scope_items i where i.scope_id = s.id) as items from public.scopes s where trade = $1`, [trade]);

  it("makes a draft, lines up the trade's subs, sends nothing, and ignores a second press", async () => {
    const id = await ready();
    expect(await makePackages(ids.owner, ids.job, id, [pick({ past: ["Snow guards"], provided: ["Dumpster on site"] })], opts)).toMatchObject({ added: ["Windows and exterior doors (supply)"], invited: 1 });
    const s = await scope("Windows");
    expect(s).toMatchObject({ status: "draft", sent: 0 });
    expect(s.items).toEqual(["New windows (A2.01)", "Snow guards"]);
    expect(readScopeText(s.description).provided).toEqual(["Dumpster on site"]);
    expect(await makePackages(ids.owner, ids.job, id, [pick()], opts)).toMatchObject({ added: [], joined: [], skipped: ["Windows and exterior doors (supply)"] });
    expect((await scope("Windows")).description).toBe(s.description);
  });
  it("lets a package that was made and then deleted be made again, without another reading", async () => {
    const id = await ready();
    const p = [pick({ trade: "Insulation", title: "Insulation" })];
    await makePackages(ids.owner, ids.job, id, p, opts);
    await asAdmin((db) => db.query("delete from public.scopes where trade = 'Insulation'"));
    expect(await makePackages(ids.owner, ids.job, id, p, opts)).toMatchObject({ added: ["Insulation"], skipped: [] });
  });
  it("adds under a draft that's already there, and leaves one that's out for bids alone", async () => {
    await asAdmin((db) => db.query("insert into public.scopes (project_id, title, trade, description, status) values ($1, 'Roof', 'Roofing', E'My own words\n\nWe provide:\n- Lifts', 'draft'), ($1, 'Paint', 'Painting', 'Sent', 'bidding')", [ids.job]));
    const r = await makePackages(ids.owner, ids.job, await ready(), [pick({ trade: "Roofing" }), pick({ trade: "Painting", title: "Painting" })], opts);
    expect(r).toMatchObject({ joined: ["Roof"], skipped: ["Painting"] });
    expect((await scope("Roofing")).description).toMatch(/^My own words\n\nWindows\.\n\nThe sheet numbers[^\n]*\n\nWe provide:\n- Lifts$/);
    expect((await scope("Roofing")).items).toEqual(["New windows (A2.01)"]);
    expect((await scope("Painting")).description).toBe("Sent");
  });
  it("keeps the drafts from anyone who isn't staff, and staff can't rewrite a reading", async () => {
    const id = await ready();
    await expect(makePackages(ids.client, ids.job, id, [pick({ trade: "Siding" })], opts)).rejects.toThrow(/gone/);
    expect((await asUser(ids.client, (tx) => tx.query("select id from public.plan_reads"))).rows).toEqual([]);
    await expect(asUser(ids.owner, (tx) => tx.query("update public.plan_reads set result = '{}'"))).rejects.toThrow(/permission denied/);
    await expect(asUser(ids.owner, (tx) => tx.query("insert into public.plan_reads (project_id) values ($1)", [ids.job]))).rejects.toThrow(/permission denied/);
  });
});
