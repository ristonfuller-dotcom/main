// The daily round of sub emails: bid-due reminders 3 days and 1 day out, and
// insurance about to run out. Only to subs who still owe a bid or have work.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.PM_MAIL_TO_LOG = "1";

const { asAdmin } = await import("@/lib/local/db");
const { runDailyChecks } = await import("@/lib/sub-emails");

const q = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows;
const sent = async (kind: string) =>
  (await q<{ to_email: string; subject: string }>("select to_email, subject from public.email_log where kind = $1 order by to_email", [kind]));

let job = "";
const sub = async (name: string, email: string, extra = "") =>
  (await q<{ id: string }>(`insert into public.subs (name, email${extra ? ", insurance_expires" : ""}) values ($1, $2${extra ? `, ${extra}` : ""}) returning id`, [name, email]))[0].id;
const scope = async (title: string, dueIn: number) =>
  (await q<{ id: string }>("insert into public.scopes (project_id, title, status, bid_due) values ($1, $2, 'bidding', current_date + $3::int) returning id", [job, title, dueIn]))[0].id;

beforeAll(async () => {
  job = (await q<{ id: string }>("insert into public.projects (name, status) values ('Duplex', 'bidding') returning id"))[0].id;
  const a = await sub("Acme Plumbing", "acme@x.test");
  const b = await sub("Busy Plumbing", "busy@x.test");
  const c = await sub("Done Plumbing", "done@x.test");
  const plumbing = await scope("Plumbing", 3);
  const roofing = await scope("Roofing", 10);
  for (const s of [a, b, c]) await q("insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [plumbing, s]);
  await q("insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [roofing, a]);
  await q("update public.scope_invites set response = 'wont_bid' where sub_id = $1", [b]);
  await q("insert into public.sub_bids (scope_id, sub_id, amount, status) values ($1, $2, 1000, 'submitted')", [plumbing, c]);
  // Insurance ending in 2 weeks, with a contract (so they have work).
  const d = await sub("Denali Drywall", "denali@x.test", "current_date + 14");
  await q("insert into public.subcontracts (project_id, sub_id, title, amount) values ($1, $2, 'Drywall', 5000)", [job, d]);
  // Same, but no work with us: no email.
  await sub("Idle Insulation", "idle@x.test", "current_date + 14");
}, 60000);

describe("reminder switch", () => {
  it("is off by default, and off sends no reminders to subs or the team", async () => {
    const [{ id }] = await q<{ id: string }>("insert into auth.users (email) values ('owner@x.test') returning id");
    await q("update public.profiles set role = 'owner' where id = $1", [id]);
    await q("insert into public.waiting_items (title, owner_id, due_date) values ('Late thing', $1, current_date - 2)", [id]);
    expect(await runDailyChecks("https://jobs.example.com")).toEqual({ reminders: 0, paperwork: 0, waiting: 0 });
    expect(await q("select kind from public.email_log")).toEqual([]);
  });
});

describe("daily sub emails, with reminders on", () => {
  beforeAll(() => q("update public.company_settings set reminder_emails = true"));

  it("reminds only subs who still owe a bid, 3 days out", async () => {
    await runDailyChecks("https://jobs.example.com");
    expect(await sent("bid_due")).toEqual([{ to_email: "acme@x.test", subject: "Bid due in 3 days: Plumbing at Duplex" }]);
  });

  it("warns a working sub before their insurance runs out, once", async () => {
    await runDailyChecks("https://jobs.example.com");
    const paper = await sent("paperwork_expiring");
    expect(paper.map((p) => p.to_email)).toEqual(["denali@x.test"]);
    expect(paper[0].subject).toMatch(/^Your liability insurance expires /);
    expect(await sent("bid_due")).toHaveLength(1); // not sent again
  });
});
