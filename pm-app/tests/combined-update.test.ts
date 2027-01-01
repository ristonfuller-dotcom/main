// Features built apart, used together on one bill: split by trade, retainage,
// lien waivers, a payment that comes back, and the release at the end.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
const { asAdmin, asUser } = await import("@/lib/local/db");

describe("a split bill all the way to the last payment", () => {
  let owner = "", subUser = "", job = "", sub = "", contract = "";
  const one = async <T,>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
  const run = async <T = Record<string, unknown>,>(uid: string, sql: string, args: unknown[] = []) => (await asUser(uid, (tx) => tx.query<T>(sql, args))).rows;
  const costs = async () => (await one<{ t: number }>("select coalesce(sum(amount), 0)::float8 as t from public.cost_entries where project_id = $1", [job])).t;
  const sign = (id: string, kind: string) => run(subUser, "select public.sign_lien_waiver($1, $2, 'Pat Framer', 'Owner', true)", [id, kind]);
  const pay = (id: string, ref: string) => run(owner, "update public.sub_invoices set status = 'paid', paid_date = current_date, paid_ref = $2 where id = $1", [id, ref]);
  const blockers = async (id: string) => (await run<{ b: string[] }>(owner, "select public.sub_invoice_pay_blockers($1) as b", [id]))[0].b;
  const inv = (id: string) => one<{ status: string; waiver_status: string; is_final: boolean; split: { account: string; amount: number }[] }>("select * from public.sub_invoices where id = $1", [id]);

  beforeAll(async () => {
    const user = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;
    owner = await user("owner@example.com");
    await one("update public.profiles set role = 'owner' where id = $1", [owner]);
    subUser = await user("frame@sub.test");
    sub = (await one<{ id: string }>("insert into public.subs (name, email) values ('Example Framing', 'frame@sub.test') returning id")).id;
    job = (await one<{ id: string }>("insert into public.projects (name, status, address, property_owner) values ('Example job', 'active', '1 Example St', 'Example LLC') returning id")).id;
    contract = (await one<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, retainage_pct, sent_at, signed_at) values ($1, $2, 'Framing and siding', 1000, 10, now(), now()) returning id", [job, sub])).id;
    await one("update public.company_settings set retainage_enabled = true, require_paperwork = false, name = 'Builder LLC'");
  }, 60000);

  it("keeps costs, retainage and waivers right through a bounced payment", async () => {
    const [{ id }] = await run<{ id: string }>(subUser, "select public.submit_sub_invoice($1, 'X-1', null, 1000, null) as id", [contract]);
    const part = (account: string, amount: number) => ({ account, category: account, amount });
    const split = (parts: unknown[]) => run(owner, "select public.set_sub_invoice_split($1, $2::jsonb)", [id, parts]);
    await split([part("Framing", 600), part("Siding", 400)]);
    await sign(id, "conditional");
    await run(owner, "select public.approve_sub_invoice($1)", [id]);
    // Splitting it differently doesn't change what's paid, so the signed waiver still stands.
    await split([part("Framing", 700), part("Siding", 300)]);
    expect(await inv(id)).toMatchObject({ waiver_status: "conditional", is_final: false });
    expect(await blockers(id)).toEqual([]);
    await pay(id, "100");
    await sign(id, "unconditional");

    await run(owner, "select public.payment_came_back($1, 'NSF')", [id]);
    expect(await inv(id)).toMatchObject({ status: "approved", waiver_status: "conditional", split: [{ account: "Framing" }, { account: "Siding" }] });
    expect(await costs()).toBe(1000);
    await pay(id, "101");
    await sign(id, "unconditional");

    // The release goes back to the same trades, isn't a cost again, and needs the final waiver.
    const [{ id: release }] = await run<{ id: string }>(owner, "select public.release_retainage($1) as id", [contract]);
    expect(await inv(release)).toMatchObject({ is_final: true, split: [{ account: "Framing", amount: 70 }, { account: "Siding", amount: 30 }] });
    expect(await blockers(release)).toEqual(["Lien waiver for this invoice (final)"]);
    await sign(release, "conditional");
    expect(await blockers(release)).toEqual([]);
    await pay(release, "102");
    await sign(release, "unconditional");
    expect(await costs()).toBe(1000);
  });
});
