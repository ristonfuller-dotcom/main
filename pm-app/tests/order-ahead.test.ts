// Things to order ahead: the order-by date follows the schedule.
import { beforeAll, describe, expect, it } from "vitest";
import { arrives, landsLate, orderState, orderWhy } from "@/lib/order-ahead";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
const { asAdmin, asUser } = await import("@/lib/local/db");
const { TOOLS } = await import("@/lib/mcp/tools");

let owner = "";
let job = "";
let other = "";
let sub = "";
const sql = async <T = Record<string, unknown>>(q: string, p: unknown[] = []) => (await asAdmin((db) => db.query<T>(q, p))).rows;
const id = async (q: string, p: unknown[] = []) => (await sql<{ id: string }>(`${q} returning id`, p))[0].id;
const task = (name: string, start: string | null, end: string | null, after: string | null = null) =>
  id("insert into public.schedule_tasks (project_id, name, start_date, end_date, after_task_id) values ($1, $2, $3, $4, $5)", [job, name, start, end, after]);
const order = (item: string, weeks: number, taskId: string, bySub: string | null = null, project = job) =>
  id("insert into public.todos (project_id, title, order_item, lead_weeks, needed_for_task_id, order_sub_id) values ($1, 'x', $2, $3, $4, $5)", [project, item, weeks, taskId, bySub]);
const get = async (todo: string) =>
  (await sql<{ title: string; due: string | null; planned: string | null; done_at: string | null; project_id: string }>("select title, due_date::text as due, planned_for::text as planned, done_at, project_id from public.todos where id = $1", [todo]))[0];

beforeAll(async () => {
  owner = await id("insert into auth.users (email) values ('owner@example.com')");
  await sql("update public.profiles set role = 'owner' where id = $1", [owner]);
  job = await id("insert into public.projects (name, status) values ('Lakeside', 'active')");
  other = await id("insert into public.projects (name, status) values ('Ridgeline', 'active')");
  sub = await id("insert into public.subs (name, email) values ('Valley Framing', 'sub@example.com')");
}, 60000);

describe("order-by dates in the database", () => {
  it("counts back from the task, and says who orders", async () => {
    const t = await task("Framing", "2027-04-01", "2027-04-20");
    expect(await get(await order("Windows", 10, t))).toMatchObject({ title: "Order: Windows", due: "2027-01-21" });
    expect((await get(await order("Trusses", 4, t, sub))).title).toBe("Check that Valley Framing ordered: Trusses");
  });

  it("moves when the schedule moves, straight or through the task before it", async () => {
    const first = await task("Slab", "2027-03-01", "2027-03-10");
    const next = await task("Walls", "2027-03-11", "2027-03-20", first);
    const o = await order("Doors", 2, next);
    await sql("update public.todos set planned_for = '2027-03-01' where id = $1", [o]);
    await sql("update public.schedule_tasks set end_date = '2027-03-17' where id = $1", [first]);
    expect(await get(o)).toMatchObject({ due: "2027-03-04", planned: null });
    await sql("update public.todos set lead_weeks = 3 where id = $1", [o]);
    expect((await get(o)).due).toBe("2027-02-25");
  });

  it("has no date until its task does, and none once the task is deleted", async () => {
    const t = await task("Cabinets", null, null);
    const o = await order("Cabinets", 8, t);
    expect((await get(o)).due).toBeNull();
    await sql("update public.schedule_tasks set start_date = '2027-08-02', end_date = '2027-08-06' where id = $1", [t]);
    expect((await get(o)).due).toBe("2027-06-07");
    await sql("delete from public.schedule_tasks where id = $1", [t]);
    expect(await get(o)).toMatchObject({ due: null, title: "Order: Cabinets" });
  });

  it("stays put once ordered, and catches up if that's undone", async () => {
    const t = await task("Power", "2027-06-01", "2027-06-02");
    const o = await order("Switchgear", 20, t);
    await sql("update public.todos set done_at = now() where id = $1", [o]);
    await sql("update public.schedule_tasks set start_date = '2027-06-08', end_date = '2027-06-09' where id = $1", [t]);
    expect((await get(o)).due).toBe("2027-01-12");
    await sql("update public.todos set done_at = null where id = $1", [o]);
    expect((await get(o)).due).toBe("2027-01-19");
  });

  it("can't be renamed, re-dated or moved to another job, but can be put off", async () => {
    const t = await task("Siding", "2027-05-01", "2027-05-10");
    const o = await order("Siding", 5, t);
    await expect(sql("update public.todos set due_date = '2027-05-01' where id = $1", [o])).rejects.toThrow(/come from the job's schedule/);
    await expect(sql("update public.todos set title = 'Hi' where id = $1", [o])).rejects.toThrow(/come from the job's schedule/);
    await expect(sql("update public.todos set project_id = $2 where id = $1", [o, other])).rejects.toThrow(/another job/);
    await expect(order("Siding", 5, t, null, other)).rejects.toThrow(/another job/);
    await sql("update public.todos set planned_for = '2027-04-01' where id = $1", [o]);
    expect((await get(o)).planned).toBe("2027-04-01");
  });

  it("goes along when its task is moved to another job", async () => {
    const t = await task("Pump house", "2027-05-01", "2027-05-10");
    const o = await order("Pump", 5, t);
    await sql("update public.schedule_tasks set project_id = $2 where id = $1", [t, other]);
    expect((await get(o)).project_id).toBe(other);
  });

  it("leaves ordinary to-dos alone", async () => {
    const o = await id("insert into public.todos (title, due_date) values ('Call', '2027-01-01')");
    await sql("update public.todos set title = 'Call back', due_date = '2027-01-02' where id = $1", [o]);
    expect(await get(o)).toMatchObject({ title: "Call back", due: "2027-01-02" });
  });

  it("works for a signed-in owner, and a sub never sees the order", async () => {
    const t = await task("Roof", "2027-05-01", "2027-05-10");
    const o = await order("Roofing", 5, t, sub);
    await asUser(owner, (tx) => tx.query("update public.schedule_tasks set start_date = '2027-05-08' where id = $1", [t]));
    expect((await get(o)).due).toBe("2027-04-03");
    const subUser = await id("insert into auth.users (email) values ('sub@example.com')");
    await sql("update public.profiles set role = 'sub' where id = $1", [subUser]);
    expect((await asUser(subUser, (tx) => tx.query("select id from public.todos where id = $1", [o]))).rows).toHaveLength(0);
  });

  it("tells the Claude connector why it can't change the date", async () => {
    const t = await task("Tile", "2027-05-01", "2027-05-10");
    const o = await order("Tile", 5, t);
    const move = TOOLS.find((x) => x.name === "move_list_item")!;
    await expect(move.run({ id: o, due_date: "2027-01-01" }, { userId: owner, origin: "https://jobs.example.com", who: "Owner" })).rejects.toThrow(/Order ahead on the Schedule page/);
  });
});

describe("order-by wording", () => {
  it("says how it stands", () => {
    expect(orderState("2027-01-01", "2027-01-03")).toEqual({ late: true, text: "2 days late" });
    expect(orderState("2027-01-03", "2027-01-03")).toEqual({ late: true, text: "Order today" });
    expect(orderState("2027-01-04", "2027-01-03")).toEqual({ late: false, text: "1 day left" });
    expect(orderState("2027-02-03", "2027-01-03")).toEqual({ late: false, text: "4 weeks left" });
    expect(orderState(null, "2027-01-03").text).toBe("No date yet");
  });
  it("says when it lands too late", () => {
    expect(arrives("2027-01-03", 2)).toBe("2027-01-17");
    expect(landsLate("2027-01-03", 2, "2027-01-16", "Framing")).toBe("1 day after Framing starts");
    expect(landsLate("2027-01-03", 2, "2027-01-17", "Framing")).toBeNull();
  });
  it("says what it's for", () => {
    expect(orderWhy({ lead_weeks: 1 }, { name: "Framing", start_date: "2027-04-01" })).toBe("for Framing, starts Apr 1, 2027 · takes 1 week");
    expect(orderWhy({ lead_weeks: 2 }, undefined)).toBe("takes 2 weeks, no schedule task picked");
  });
});
