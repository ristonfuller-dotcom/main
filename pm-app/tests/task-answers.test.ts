// Subs saying yes or no to their dates: who can answer, and what makes an
// answer stop counting (the dates or the sub changed).
import { beforeAll, describe, expect, it } from "vitest";
import { answerState, dayRange, type AnswerTask, type DateAnswer } from "@/lib/task-answers";
import { needsAttention } from "@/lib/today";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
const { asAdmin, asUser } = await import("@/lib/local/db");

const one = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
const run = <T = Record<string, unknown>>(uid: string, sql: string, args: unknown[] = []) => asUser(uid, async (tx) => (await tx.query<T>(sql, args)).rows);
const newUser = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;

const TODAY = "2027-03-01";
let owner = "", subUser = "", otherUser = "", client = "", subId = "", otherId = "", jobId = "", taskId = "";

const answer = (uid: string, yes: boolean, start: string, end: string, note: string | null = null) =>
  run(uid, "select public.answer_task_dates($1, $2, $3, $4, $5)", [taskId, start, end, yes, note]);
const state = async () => {
  const t = await one<AnswerTask>("select id, sub_id, start_date, end_date, status::text as status, percent_complete from public.schedule_tasks where id = $1", [taskId]);
  return answerState(t, await one<DateAnswer>("select * from public.task_date_answers where task_id = $1", [taskId]), TODAY);
};

beforeAll(async () => {
  owner = await newUser("owner@example.com");
  await one("update public.profiles set role = 'owner' where id = $1", [owner]);
  subUser = await newUser("dirt@sub.test");
  otherUser = await newUser("other@sub.test");
  client = await newUser("client@home.test");
  subId = (await one<{ id: string }>("insert into public.subs (name, email) values ('Dirt Co', 'dirt@sub.test') returning id")).id;
  otherId = (await one<{ id: string }>("insert into public.subs (name, email) values ('Other Co', 'other@sub.test') returning id")).id;
  const clientId = (await one<{ id: string }>("insert into public.clients (name, email) values ('Client', 'client@home.test') returning id")).id;
  jobId = (await one<{ id: string }>("insert into public.projects (name, status, client_id) values ('Duplex', 'active', $1) returning id", [clientId])).id;
  taskId = (await one<{ id: string }>(
    "insert into public.schedule_tasks (project_id, name, sub_id, start_date, end_date) values ($1, 'Excavation', $2, '2027-03-08', '2027-03-12') returning id", [jobId, subId],
  )).id;
}, 60000);

describe("answering for dates", () => {
  it("counts until the dates move, then needs a new answer", async () => {
    expect(await state()).toBe("none");
    await answer(subUser, true, "2027-03-08", "2027-03-12");
    await answer(subUser, true, "2027-03-08", "2027-03-12"); // a second tap changes nothing
    expect(await state()).toBe("yes");
    await run(owner, "update public.schedule_tasks set start_date = '2027-03-15', end_date = '2027-03-19' where id = $1", [taskId]);
    expect(await state()).toBe("moved");
    // A page left open on the old dates can't confirm the new ones.
    await expect(answer(subUser, true, "2027-03-08", "2027-03-12")).rejects.toThrow(/just changed/);
    expect(await state()).toBe("moved");
    await answer(subUser, false, "2027-03-15", "2027-03-19", "  After the 22nd ");
    expect(await state()).toBe("no");
    expect(await one("select note, by_office from public.task_date_answers where task_id = $1", [taskId])).toEqual({ note: "After the 22nd", by_office: false });
  });

  it("needs a new answer when a task it waits on pushes it", async () => {
    const before = (await one<{ id: string }>("insert into public.schedule_tasks (project_id, name, start_date, end_date) values ($1, 'Clearing', '2027-03-01', '2027-03-05') returning id", [jobId])).id;
    await run(owner, "update public.schedule_tasks set after_task_id = $2 where id = $1", [taskId, before]);
    await answer(subUser, true, "2027-03-15", "2027-03-19");
    await run(owner, "update public.schedule_tasks set end_date = '2027-03-16' where id = $1", [before]);
    expect(await state()).toBe("moved");
  });

  it("is only for the sub on the task and the office", async () => {
    const { start_date: s, end_date: e } = await one<{ start_date: string; end_date: string }>("select start_date, end_date from public.schedule_tasks where id = $1", [taskId]);
    await expect(answer(otherUser, true, s, e)).rejects.toThrow(/isn't on your schedule/);
    await expect(answer(client, true, s, e)).rejects.toThrow(/isn't on your schedule/);
    expect(await run(subUser, "select task_id from public.task_date_answers")).toHaveLength(1);
    expect(await run(otherUser, "select task_id from public.task_date_answers")).toEqual([]);
    expect(await run(client, "select task_id from public.task_date_answers")).toEqual([]);
    // Nobody can write the table directly, not even for their own task.
    await run(subUser, "update public.task_date_answers set can_make_it = false").catch(() => null);
    expect((await one<{ can_make_it: boolean }>("select can_make_it from public.task_date_answers")).can_make_it).toBe(true);
    await answer(owner, true, s, e);
    expect(await state()).toBe("yes");
    expect((await one<{ by_office: boolean }>("select by_office from public.task_date_answers")).by_office).toBe(true);
    // A different sub on the task starts fresh, and the old one can't answer anymore.
    await run(owner, "update public.schedule_tasks set sub_id = $2 where id = $1", [taskId, otherId]);
    expect(await state()).toBe("none");
    await expect(answer(subUser, true, s, e)).rejects.toThrow(/isn't on your schedule/);
  });
});

describe("answerState", () => {
  const t: AnswerTask = { id: "t", sub_id: "s", start_date: "2027-03-08", end_date: "2027-03-12", status: "not_started", percent_complete: 0 };
  it("asks nothing with no sub, no dates, or once work has started", () => {
    expect(answerState(t, null, TODAY)).toBe("none");
    expect(answerState({ ...t, start_date: TODAY }, null, TODAY)).toBe("none");
    for (const x of [{ sub_id: null }, { start_date: null, end_date: null }, { status: "done" }, { percent_complete: 10 }, { start_date: "2027-02-28" }])
      expect(answerState({ ...t, ...x }, null, TODAY)).toBeNull();
  });

  it("puts only a real \"can't make it\" on Needs you", () => {
    const a: DateAnswer = { task_id: "t", sub_id: "s", start_date: t.start_date!, end_date: t.end_date!, can_make_it: false, note: "After the 22nd", by_office: false };
    const needs = (dateAnswers: DateAnswer[]) => needsAttention({
      today: TODAY, in3: "2027-03-04", in30: "2027-03-31", clientsOn: false, jobName: new Map([["j", "Duplex"]]), subName: new Map([["s", "Dirt Co"]]), subsLate: [],
      tasks: [{ ...t, name: "Excavation", project_id: "j" }], dateAnswers,
    });
    expect(needs([a])).toEqual([{ text: 'Dirt Co can\'t make Excavation, set to start Mar 8, 2027 (Duplex). They said: "After the 22nd"', href: "/projects/j/schedule#task-t", tone: "bad" }]);
    expect(needs([])).toEqual([]);
    expect(needs([{ ...a, can_make_it: true }])).toEqual([]);
    expect(needs([{ ...a, end_date: "2027-03-11" }])).toEqual([]);
  });

  it("writes the days out", () => {
    expect(dayRange("2027-03-08", "2027-03-12")).toBe("Mon, Mar 8 to Fri, Mar 12");
    expect(dayRange("2027-03-08", "2027-03-08")).toBe("Mon, Mar 8");
  });
});
