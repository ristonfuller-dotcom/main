// Paying several bills from one sub with one check: bills paid the same day
// count as one payment, but an earlier payment still needs its unconditional
// waiver before the next one goes out.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const { todayLocal } = await import("@/lib/format");
const lastWeek = todayLocal(-7);
const nextWeek = todayLocal(7);

let owner = "";
let subId = "";
let contract = "";
let jobId = "";

const q = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows;

async function bill(no: string, amount: number): Promise<string> {
  const [r] = await q<{ id: string }>(
    `insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, amount, status, waiver_status)
     values ($1, $2, $3, $4, $5, 'approved', 'conditional') returning id`,
    [contract, subId, jobId, no, amount],
  );
  return r.id;
}
const pay = (id: string, day: string) =>
  asUser(owner, (tx) => tx.query("update public.sub_invoices set status = 'paid', paid_date = $2, paid_ref = '2001' where id = $1", [id, day]));
const blockers = async (id: string) =>
  (await asUser(owner, (tx) => tx.query<{ b: string[] }>("select public.sub_invoice_pay_blockers($1) as b", [id]))).rows[0].b;

beforeAll(async () => {
  [{ id: owner }] = await q<{ id: string }>("insert into auth.users (email) values ('owner@example.com') returning id");
  await q("update public.profiles set role = 'owner' where id = $1", [owner]);
  [{ id: subId }] = await q<{ id: string }>(
    "insert into public.subs (name, insurance_expires, workers_comp_exempt, w9_received) values ('Bright Electric', current_date + 365, true, true) returning id",
  );
  [{ id: jobId }] = await q<{ id: string }>("insert into public.projects (name, status) values ('Duplex', 'active') returning id");
  [{ id: contract }] = await q<{ id: string }>(
    "insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at) values ($1, $2, 'Electrical', 30000, now(), now()) returning id",
    [jobId, subId],
  );
}, 60000);

describe("paying a sub's bills together", () => {
  it("pays two bills with one check the same day", async () => {
    const a = await bill("BE-1", 10000);
    const b = await bill("BE-2", 2000);
    await pay(a, lastWeek);
    await expect(pay(b, lastWeek)).resolves.toBeTruthy();
    const rows = await q<{ status: string }>("select status from public.sub_invoices where id = any($1)", [[a, b]]);
    expect(rows.every((r) => r.status === "paid")).toBe(true);
  });

  it("still holds the next payment until the earlier one has its unconditional waiver", async () => {
    const c = await bill("BE-3", 3000);
    expect((await blockers(c)).join(" ")).toMatch(/Unconditional waiver for the last payment \(#BE-1, #BE-2\)/);
    await expect(pay(c, nextWeek)).rejects.toThrow(/Unconditional waiver/);
    await q("update public.sub_invoices set waiver_status = 'unconditional' where invoice_no in ('BE-1', 'BE-2')");
    expect(await blockers(c)).toEqual([]);
    await expect(pay(c, nextWeek)).resolves.toBeTruthy();
  });
});
