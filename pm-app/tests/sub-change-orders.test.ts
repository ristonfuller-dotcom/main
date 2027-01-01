// Change orders on a sub's contract: approving moves the contract and budget,
// and the sub sees only their own change orders (never the client price).
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");

let owner = "";
let subA = "";
let subB = "";
let contract = "";
let line = "";
let jobId = "";

async function newUser(email: string): Promise<string> {
  const { rows } = await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]));
  return rows[0].id;
}
const one = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];

beforeAll(async () => {
  owner = await newUser("owner@example.com");
  await asAdmin((db) => db.query("update public.profiles set role = 'owner' where id = $1", [owner]));
  subA = await newUser("a@plumbing.test");
  subB = await newUser("b@electric.test");
  const a = await one<{ id: string }>("insert into public.subs (name, email) values ('A Plumbing', 'a@plumbing.test') returning id");
  await one("insert into public.subs (name, email) values ('B Electric', 'b@electric.test') returning id");
  jobId = (await one<{ id: string }>("insert into public.projects (name, status) values ('Duplex', 'active') returning id")).id;
  line = (await one<{ id: string }>("insert into public.budget_lines (project_id, name, category, budgeted_cost, committed_cost, price) values ($1, 'Plumbing', 'Plumbing', 10000, 10000, 0) returning id", [jobId])).id;
  contract = (await one<{ id: string }>(
    "insert into public.subcontracts (project_id, sub_id, budget_line_id, title, amount, sent_at, signed_at) values ($1, $2, $3, 'Plumbing', 10000, now(), now()) returning id",
    [jobId, a.id, line],
  )).id;
}, 60000);

describe("sub change orders", () => {
  it("moves the contract, budget and committed cost by the same amount", async () => {
    await asUser(owner, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into public.change_orders (project_id, title, subcontract_id, sub_change, cost_change, price_change, budget_line_id)
         values ($1, 'Extra hose bibs', $2, 1250, 1250, 2000, $3) returning id`,
        [jobId, contract, line],
      );
      await tx.query("select public.approve_change_order($1, 'Owner')", [rows[0].id]);
    });
    // The contract is signed, so the sub's part waits for their yes.
    const { id } = await one<{ id: string }>("select id from public.change_orders where sub_asked_at is not null");
    await asUser(subA, (tx) => tx.query("select public.answer_sub_change($1, true, 'Al')", [id]));
    expect(Number((await one<{ amount: string }>("select amount from public.subcontracts where id = $1", [contract])).amount)).toBe(11250);
    const l = await one<{ budgeted_cost: string; committed_cost: string }>("select budgeted_cost, committed_cost from public.budget_lines where id = $1", [line]);
    expect(Number(l.budgeted_cost)).toBe(11250);
    expect(Number(l.committed_cost)).toBe(11250);
  });

  it("shows the sub their own change orders, without the client price", async () => {
    const mine = await asUser(subA, (tx) => tx.query<Record<string, unknown>>("select * from public.sub_contract_changes($1)", [contract]));
    expect(mine.rows).toHaveLength(1);
    expect(mine.rows[0].title).toBe("Extra hose bibs");
    expect(Number(mine.rows[0].sub_change)).toBe(1250);
    expect(Object.keys(mine.rows[0])).not.toContain("price_change");
    // The table itself stays staff-only.
    const direct = await asUser(subA, (tx) => tx.query("select * from public.change_orders"));
    expect(direct.rows).toHaveLength(0);
  });

  it("shows another sub nothing", async () => {
    const theirs = await asUser(subB, (tx) => tx.query("select * from public.sub_contract_changes($1)", [contract]));
    expect(theirs.rows).toHaveLength(0);
  });
});
