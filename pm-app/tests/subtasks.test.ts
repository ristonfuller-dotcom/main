// Main tasks and subtasks: the rules in the database, the page's grouping, and
// the Claude connector's list tools.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const { TOOLS } = await import("@/lib/mcp/tools");
const { byDay, searchTree, todoTree } = await import("@/lib/todo-list");
type TodoRow = import("@/lib/todo-list").TodoRow;

let owner = "";
let jobA = "";
let jobB = "";

const sql = async <T = Record<string, unknown>>(q: string, p: unknown[] = []) => (await asAdmin((db) => db.query<T>(q, p))).rows;
const add = async (title: string, extra: { parent?: string; job?: string | null } = {}) =>
  (await sql<{ id: string }>("insert into public.todos (title, parent_id, project_id) values ($1, $2, $3) returning id", [title, extra.parent ?? null, extra.job ?? null]))[0].id;
const get = async (id: string) => (await sql<{ parent_id: string | null; project_id: string | null; done_at: string | null }>("select parent_id, project_id, done_at from public.todos where id = $1", [id]))[0];
const done = (id: string, yes = true) => sql("update public.todos set done_at = case when $2 then now() end where id = $1", [id, yes]);

type Out = { status: string; item: Record<string, unknown> } & Record<string, unknown>;
const tool = (name: string, args: Record<string, unknown>) =>
  TOOLS.find((t) => t.name === name)!.run(args, { userId: owner, origin: "https://jobs.example.com", who: "Owner" }) as Promise<Out>;

beforeAll(async () => {
  owner = (await sql<{ id: string }>("insert into auth.users (email) values ('owner@example.com') returning id"))[0].id;
  await sql("update public.profiles set role = 'owner' where id = $1", [owner]);
  jobA = (await sql<{ id: string }>("insert into public.projects (name, status) values ('Lakeside', 'active') returning id"))[0].id;
  jobB = (await sql<{ id: string }>("insert into public.projects (name, status) values ('Ridgeline', 'active') returning id"))[0].id;
}, 60000);

describe("subtask rules in the database", () => {
  it("puts a subtask on its main task's job and moves it along", async () => {
    const main = await add("Water permit", { job: jobA });
    const kid = await add("Survey", { parent: main });
    expect((await get(kid)).project_id).toBe(jobA);
    await expect(sql("update public.todos set project_id = $1 where id = $2", [jobB, kid])).rejects.toThrow(/subtask of "Water permit"/);
    await sql("update public.todos set project_id = $1 where id = $2", [jobB, main]);
    expect((await get(kid)).project_id).toBe(jobB);
  });

  it("allows one level only", async () => {
    const main = await add("Main");
    const kid = await add("Kid", { parent: main });
    const other = await add("Other");
    await expect(add("Grandkid", { parent: kid })).rejects.toThrow(/is a subtask itself/);
    await expect(sql("update public.todos set parent_id = $1 where id = $2", [other, main])).rejects.toThrow(/has subtasks of its own/);
    await expect(sql("update public.todos set parent_id = id where id = $1", [other])).rejects.toThrow(/own subtask/);
  });

  it("holds the main task open until every subtask is done, and reopens it", async () => {
    const main = await add("Final inspection");
    const kid = await add("Handrails", { parent: main });
    await expect(done(main)).rejects.toThrow(/still has 1 open subtask\. Finish or remove it first/);
    await done(kid);
    await done(main);
    expect((await get(main)).done_at).not.toBeNull();
    await done(kid, false);
    expect((await get(main)).done_at).toBeNull();
  });

  it("keeps the subtasks when the main task is deleted", async () => {
    const main = await add("Gone soon", { job: jobA });
    const kid = await add("Stays", { parent: main });
    await sql("delete from public.todos where id = $1", [main]);
    expect(await get(kid)).toMatchObject({ parent_id: null, project_id: jobA });
  });

  it("deletes a job with main tasks and subtasks on it", async () => {
    const [{ id }] = await sql<{ id: string }>("insert into public.projects (name) values ('Short lived') returning id");
    const main = await add("M", { job: id });
    const kid = await add("K", { parent: main });
    await sql("delete from public.projects where id = $1", [id]);
    expect(await get(kid)).toBeUndefined();
  });

  it("lets a sub finish and reopen their own subtask, without seeing the main task", async () => {
    const [{ id: sub }] = await sql<{ id: string }>("insert into public.subs (name, email) values ('Acme Rail', 'rail@example.com') returning id");
    const [{ id: user }] = await sql<{ id: string }>("insert into auth.users (email) values ('rail@example.com') returning id");
    await sql("update public.profiles set role = 'sub', sub_id = $1 where id = $2", [sub, user]);
    const main = await add("Closeout", { job: jobA });
    const kid = await add("Fix rail", { parent: main });
    await sql("update public.todos set assigned_sub_id = $1 where id = $2", [sub, kid]);
    const mark = (yes: boolean) => asUser(user, (tx) => tx.query("select public.sub_set_todo_done($1, $2)", [kid, yes]));
    await mark(true);
    await done(main);
    await mark(false);
    expect((await get(main)).done_at).toBeNull();
    const seen = await asUser(user, (tx) => tx.query<{ id: string }>("select id from public.todos"));
    expect(seen.rows.map((r) => r.id)).toEqual([kid]);
  });
});

describe("list tools for Claude", () => {
  it("adds a subtask under a main task by title, on its job", async () => {
    const main = await tool("add_to_my_list", { title: "Well permit", job: "Lakeside" });
    const kid = await tool("add_to_my_list", { title: "Water samples", main_task: "well permit" });
    expect(kid.status).toBe("added");
    expect(kid.item).toMatchObject({ job: "Lakeside", main_task: { id: main.item.id, title: "Well permit" } });
    expect((await tool("add_to_my_list", { title: "Water samples", main_task: main.item.id as string })).status).toBe("already_on_list");
    await expect(tool("add_to_my_list", { title: "Meters", main_task: "well permit", job: "Ridgeline" })).rejects.toThrow(/No open item matches/);
    await expect(tool("set_item_done", { id: main.item.id })).rejects.toThrow(/open subtasks: Water samples/);
    const list = (await tool("get_my_list", {})) as unknown as { no_date: Record<string, unknown>[] };
    expect(list.no_date.find((t) => t.id === main.item.id)).toMatchObject({ subtasks: 1, open_subtasks: 1, main_task: null });
  });

  it("puts an item already on the list under a main task instead of adding a copy", async () => {
    const loose = await tool("add_to_my_list", { title: "Meter payment", job: "Lakeside" });
    const r = await tool("add_to_my_list", { title: "meter payment", main_task: "Well permit" });
    expect(r.status).toBe("put_under_main_task");
    expect(r.item.id).toBe(loose.item.id);
  });

  it("moves an item under a main task and back out", async () => {
    const item = await tool("add_to_my_list", { title: "PFAS test", job: "Ridgeline", due_date: "2027-04-01" });
    const id = item.item.id;
    const under = await tool("move_list_item", { id, main_task: "Well permit" });
    expect(under.item).toMatchObject({ job: "Lakeside", due_date: "2027-04-01", main_task: { title: "Well permit" } });
    await expect(tool("move_list_item", { id, job: "Ridgeline" })).rejects.toThrow(/is a subtask of "Well permit"/);
    const out = await tool("move_list_item", { id, main_task: "none", job: "Ridgeline" });
    expect(out.item).toMatchObject({ job: "Ridgeline", main_task: null });
  });
});

describe("how the list page arranges items", () => {
  const row = (id: string, o: Partial<TodoRow> = {}): TodoRow => ({
    id, title: id, project_id: null, parent_id: null, kind: "todo", notes: null, location: null, assigned_sub_id: null,
    due_date: null, planned_for: null, done_at: null, created_at: `2026-12-01T00:00:0${id.length}Z`, ...o,
  });
  const rows = [
    row("undated"),
    row("permit"),
    row("survey", { parent_id: "permit", planned_for: "2026-12-20", notes: "needs septic" }),
    row("pfas", { parent_id: "permit", due_date: "2027-04-01" }),
    row("soon", { planned_for: "2026-12-22" }),
    row("orphan", { parent_id: "not-here" }),
  ];
  it("nests subtasks and sorts by the soonest open day", () => {
    const t = todoTree(rows);
    expect(t.map((n) => n.item.id)).toEqual(["permit", "soon", "orphan", "undated"]);
    expect(t[0].kids.map((k) => k.id)).toEqual(["pfas", "survey"]);
  });
  it("searches titles and notes, keeping the main task", () => {
    expect(searchTree(todoTree(rows), "septic").map((n) => [n.item.id, n.kids.map((k) => k.id)])).toEqual([["permit", ["survey"]]]);
    expect(searchTree(todoTree(rows), "permit")[0].kids).toHaveLength(2);
  });
  it("splits by day", () => {
    const g = Object.fromEntries(byDay(rows.map((r) => ({ ...r, day: r.planned_for ?? r.due_date })), "2026-12-21", "2026-12-28").map((x) => [x.label, x.rows.map((r) => r.id)]));
    expect(g).toEqual({ Late: ["survey"], "Next 7 days": ["soon"], Later: ["pfas"], "No date": ["undated", "permit", "orphan"] });
  });
});
