// One sub bill split across trades: job costs, retainage, rejecting, and who may do it.
import { beforeAll, describe, expect, it } from "vitest";
import { readSplit } from "@/lib/bill-split";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
const { asAdmin, asUser } = await import("@/lib/local/db");

describe("reading the split form", () => {
  const row = (account: string, amount: string) => ({ account, amount });
  it("gives a blank amount what's left, to the cent", () => {
    expect(readSplit(1000.1, [row("Framing", "$600.05"), row("Siding", ""), row("", "")])).toMatchObject({
      parts: [{ account: "Framing", amount: 600.05 }, { account: "Siding", category: "Siding", amount: 400.05 }],
    });
    expect(readSplit(1000, [row("", "")])).toEqual({ parts: [] });
  });
  it("says what's wrong", () => {
    const bad = (...rows: { account: string; amount: string }[]) => (readSplit(1000, rows) as { error: string }).error;
    expect(bad(row("Framing", "600"))).toMatch(/\$400\.00 of the bill isn't split/);
    expect(bad(row("Framing", "1100"), row("Siding", ""))).toMatch(/more than the bill/);
    expect(bad(row("Framing", ""), row("Siding", ""))).toMatch(/Only one/);
    expect(bad(row("Framing", "500"), row("Framing", "500"))).toMatch(/twice/);
    expect(bad(row("", "500"))).toMatch(/Pick a trade/);
    expect(bad(row("Framing", "-5"))).toMatch(/isn't an amount/);
  });
});

describe("a split bill in the database", () => {
  let owner = "", subUser = "", job = "", sub = "", contract = "", n = 0;
  const one = async <T,>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
  const all = async <T,>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows;
  const run = (sql: string, args: unknown[], uid = owner) => asUser(uid, (tx) => tx.query<Record<string, string>>(sql, args)).then((r) => r.rows);
  const bill = async (amount: number) =>
    (await one<{ id: string }>("insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount) values ($1, $2, $3, $4, '2027-01-05', $5) returning id", [contract, sub, job, `X-${++n}`, amount])).id;
  const part = (account: string, amount: number) => ({ account, category: account, amount });
  const split = (id: string, parts: unknown[], uid = owner) => run("select public.set_sub_invoice_split($1, $2::jsonb)", [id, parts], uid);
  const approve = (id: string, deny: string | null = null) => run("select public.approve_sub_invoice($1, $2)", [id, deny]);
  const costs = () => all<{ category: string; amount: number }>("select category, amount::float8 as amount from public.cost_entries where project_id = $1 order by amount desc", [job]);
  const parts = async (id: string) => (await one<{ split: { account: string | null; amount: number; held: number }[] }>("select split from public.sub_invoices where id = $1", [id])).split;

  beforeAll(async () => {
    const user = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;
    owner = await user("owner@example.com");
    await one("update public.profiles set role = 'owner' where id = $1", [owner]);
    subUser = await user("frame@sub.test");
    sub = (await one<{ id: string }>("insert into public.subs (name, email) values ('Example Framing', 'frame@sub.test') returning id")).id;
    job = (await one<{ id: string }>("insert into public.projects (name, status) values ('Example job', 'active') returning id")).id;
    contract = (await one<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, retainage_pct, sent_at, signed_at) values ($1, $2, 'Framing and siding', 60000, 10, now(), now()) returning id", [job, sub])).id;
    await one("update public.company_settings set retainage_enabled = true, require_waiver = false");
  }, 60000);

  it("puts each trade's part in the job's costs and shares out the retainage exactly", async () => {
    const id = await bill(1000.01);
    await expect(split(id, [part("Framing", 600), part("Siding", 300)])).rejects.toThrow(/add up to \$900\.00/);
    await split(id, [part("Framing", 333.33), part("Siding", 333.34), part("Roofing", 333.34)]);
    await approve(id);
    expect((await costs()).map((c) => c.amount)).toEqual([333.34, 333.34, 333.33]);
    const p = await parts(id);
    expect(Math.round(p.reduce((s, x) => s + Number(x.held), 0) * 100)).toBe(10000);
    // Changing it after approval replaces the costs, never adds to them.
    await split(id, [part("Framing", 700.01), part("Siding", 300)]);
    expect(await costs()).toEqual([{ category: "Framing", amount: 700.01 }, { category: "Siding", amount: 300 }]);
    await split(id, []);
    expect(await costs()).toEqual([{ category: "Framing and siding", amount: 1000.01 }]);
    await split(id, [part("Framing", 700.01), part("Siding", 300)]);
    await run("select public.reject_sub_invoice($1, 'Wrong job')", [id]);
    expect(await costs()).toEqual([]);
  });

  it("releases retainage to the trades it was held from", async () => {
    const a = await bill(1000);
    await split(a, [part("Framing", 600), part("Siding", 400)]);
    await approve(a);
    await approve(await bill(500));
    const [{ id }] = await run("select public.release_retainage($1) as id", [contract]);
    expect((await parts(id)).map((p) => [p.account, Number(p.amount)])).toEqual([["Framing", 60], ["Siding", 40], [null, 50]]);
    await expect(split(a, [])).rejects.toThrow(/already released/);
    await run("select public.reject_sub_invoice($1, 'Later')", [id]);
    await split(a, []);
  });

  it("must match what's approved when extra work is turned down", async () => {
    const id = await bill(1000);
    await one("update public.sub_invoices set extra_amount = 200, extra_reason = 'More' where id = $1", [id]);
    await split(id, [part("Framing", 600), part("Siding", 400)]);
    await expect(approve(id, "Not agreed")).rejects.toThrow(/doesn't add up to the \$800\.00/);
    await split(id, [part("Framing", 500), part("Siding", 300)]);
    await approve(id, "Not agreed");
  });

  it("is for staff, and stops once the bill is in QuickBooks", async () => {
    const id = await bill(100);
    await expect(split(id, [part("Framing", 100)], subUser)).rejects.toThrow(/not found/);
    await expect(run("select public.record_sub_invoice_cost($1)", [id])).rejects.toThrow(/permission denied/);
    await one("insert into public.qbo_links (entity, local_id, qbo_id) values ('sub_invoice', $1, '9')", [id]);
    await expect(split(id, [part("Framing", 100)])).rejects.toThrow(/already in QuickBooks/);
  });
});
