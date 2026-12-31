// "Waiting on" list: urgency, history trigger, and owner emails.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.PM_MAIL_TO_LOG = "1";

const { asAdmin } = await import("@/lib/local/db");
const { todayLocal } = await import("@/lib/format");
const w = await import("@/lib/waiting");

let riston = "";
let shawn = "";
let jobId = "";

async function newStaff(email: string, name: string): Promise<string> {
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]));
  await asAdmin((db) => db.query("update public.profiles set role = 'owner', full_name = $2 where id = $1", [rows[0].id, name]));
  return rows[0].id;
}

beforeAll(async () => {
  riston = await newStaff("riston@example.com", "Riston");
  shawn = await newStaff("shawn@example.com", "Shawn");
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into public.projects (name, status) values ('Hyer Spur Site Work', 'active') returning id"));
  jobId = rows[0].id;
}, 60000);

describe("urgency and wording", () => {
  const t = "2026-12-16";
  it("sorts late first and undated last", () => {
    const s = w.sortWaiting([{ due_date: null }, { due_date: "2026-12-20" }, { due_date: "2026-12-10" }]);
    expect(s.map((x) => x.due_date)).toEqual(["2026-12-10", "2026-12-20", null]);
  });
  it("says how late or when", () => {
    expect(w.waitingState("2026-12-15", t, "2026-12-19")).toBe("late");
    expect(w.waitingState(t, t, "2026-12-19")).toBe("today");
    expect(w.waitingState("2026-12-18", t, "2026-12-19")).toBe("soon");
    expect(w.dueText("2026-12-14", t)).toMatch(/^2 days late/);
    expect(w.dueText("2026-12-17", t)).toBe("due tomorrow");
    expect(w.dueText(null, t)).toBe("no due date");
  });
  it("only keeps web links", () => {
    expect(w.cleanLink("javascript:alert(1)")).toBeNull();
    expect(w.cleanLink("https://outlook.office365.com/owa/?ItemID=1")).toContain("https://");
  });
});

describe("history and reminders", () => {
  it("logs who has it and every hand-off", async () => {
    const id = await asAdmin(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.waiting_items (project_id, title, owner_id, waiting_for, due_date)
         values ($1, 'Send DNR the deed', $2, 'DNR water rights', current_date - 2) returning id`,
        [jobId, shawn],
      );
      await db.query("update public.waiting_items set owner_id = $2 where id = $1", [rows[0].id, riston]);
      return rows[0].id;
    });
    const notes = (await asAdmin((db) => db.query<{ body: string }>("select body from public.waiting_item_notes where item_id = $1 order by created_at", [id]))).rows.map((r) => r.body);
    expect(notes[0]).toMatch(/^Added\. Owner: Shawn/);
    expect(notes).toContain("Handed to Riston");
  });

  it("emails the owner once a day while late, and the day before it's due", async () => {
    await asAdmin((db) => db.query("insert into public.waiting_items (title, owner_id, due_date) values ('Sign the DEC form', $1, current_date + 1)", [shawn]));
    const first = await w.runWaitingReminders("https://jobs.example.com", { anyHour: true });
    expect(first.sent).toBe(2);
    const again = await w.runWaitingReminders("https://jobs.example.com", { anyHour: true });
    expect(again.sent).toBe(0);
    const log = (await asAdmin((db) => db.query<{ kind: string; to_email: string; body: string }>("select kind, to_email, body from public.email_log where kind like 'waiting%' order by kind"))).rows;
    expect(log.map((l) => `${l.kind}:${l.to_email}`)).toEqual(["waiting_due:shawn@example.com", "waiting_late:riston@example.com"]);
    expect(log[1].body).toContain("Who needs it: DNR water rights");
    expect(log[1].body).toContain("Job: Hyer Spur Site Work");
    expect(log[1].body).toContain("https://jobs.example.com/waiting/");
  });

  it("emails a new owner when handed an item, not when you take it yourself", async () => {
    const id = (await asAdmin((db) => db.query<{ id: string }>("insert into public.waiting_items (title, owner_id, due_date) values ('Call the borough', $1, $2) returning id", [shawn, todayLocal(5)]))).rows[0].id;
    await w.emailWaitingHandoff(id, riston, "https://jobs.example.com");
    await w.emailWaitingHandoff(id, shawn, "https://jobs.example.com");
    const log = (await asAdmin((db) => db.query<{ subject: string; body: string }>("select subject, body from public.email_log where kind = 'waiting_handoff'"))).rows;
    expect(log).toHaveLength(1);
    expect(log[0].subject).toMatch(/^You have this now: Call the borough/);
    expect(log[0].body).toContain("Riston handed this to you");
  });

  it("sends no reminders for tracked emails, and a hand-off doesn't promise any", async () => {
    const add = (key: string, days: number) => asAdmin((db) => db.query<{ id: string }>(
      "insert into public.waiting_items (title, owner_id, due_date, email_key, email_state) values ('Answer the agency', $1, $2, $3, 'answer') returning id", [shawn, todayLocal(days), key]));
    const id = (await add("late", -2)).rows[0].id;
    await add("due-tomorrow", 1);
    expect((await w.runWaitingReminders("https://jobs.example.com", { anyHour: true })).sent).toBe(0);
    await w.emailWaitingHandoff(id, riston, "https://jobs.example.com");
    const log = (await asAdmin((db) => db.query<{ kind: string; body: string }>("select kind, body from public.email_log where subject like '%Answer the agency%'"))).rows;
    expect(log.map((l) => l.kind)).toEqual(["waiting_handoff"]);
    expect(log[0].body).not.toContain("every morning");
  });
});
