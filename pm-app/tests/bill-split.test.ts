// One sub bill split across trades: job costs, retainage, rejecting, and who may do it.
import { beforeAll, describe, expect, it } from "vitest";
import { readSplit, shareOut, tradesLeft, type SplitPart } from "@/lib/bill-split";
import { tradesNamed } from "@/lib/qbo-trades";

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

describe("a contract with a price for each trade", () => {
  const prices: SplitPart[] = [{ account: "Framing", category: "Framing", amount: 600 }, { account: "Siding", category: "Siding", amount: 300 }, { account: "Roofing", category: "Roofing", amount: 100 }];
  const part = (account: string, amount: number) => ({ account, category: account, amount });
  it("knows what's left on each, with extra work waiting for a yes left out", () => {
    const left = tradesLeft(prices, [
      { status: "approved", split: [part("Framing", 400)] },
      { status: "submitted", split: [part("Framing", 100), part("Siding", 150)], extra_account: "Siding", extra_amount: 50 },
      { status: "rejected", split: [part("Roofing", 100)] },
    ])!;
    expect(left.map((t) => t.left)).toEqual([100, 200, 100]);
    expect(tradesLeft(null, [])).toBeUndefined();
    // One lump total goes where there's money left, and always adds up.
    expect(shareOut(200, left)).toEqual([50, 100, 50]);
    expect(shareOut(100.01, left).reduce((a, b) => a + b, 0)).toBeCloseTo(100.01, 5);
    expect(shareOut(100, left.map((t) => ({ ...t, left: 0 })))).toEqual([60, 30, 10]);
  });
  it("spots the trades a title names", () => {
    expect(tradesNamed("Framing, siding and roofing")).toEqual(["Framing", "Siding", "Roofing"]);
    expect(tradesNamed("Building 5")).toEqual([]);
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

  it("takes the split read from the PDF once, and keeps extra work on its own trade", async () => {
    contract = (await one<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at) values ($1, $2, 'Framing, siding and roofing', 1000, now(), now()) returning id", [job, sub])).id;
    const price = (parts: unknown[], uid = owner) => run("select public.set_contract_trade_prices($1, $2::jsonb)", [contract, parts], uid);
    const suggest = (id: string, parts: unknown[] | null, account: string | null = null, uid = subUser) =>
      run("select public.suggest_invoice_split($1, $2::jsonb, $3::jsonb, $4)", [id, parts, { from: "pdf", check: ["Look"] }, account], uid);
    const prices = async () => (await one<{ trade_prices: { account: string; amount: number }[] }>("select trade_prices from public.subcontracts where id = $1", [contract])).trade_prices.map((p) => Number(p.amount));
    const amounts = async (id: string) => (await parts(id)).map((p) => [p.account, Number(p.amount)]);
    const note = async (id: string) => (await one<{ split_note: unknown }>("select split_note from public.sub_invoices where id = $1", [id])).split_note;

    await expect(price([part("Framing", 600), part("Siding", 300)])).rejects.toThrow(/add up to the contract, \$1,000\.00/);
    await expect(price([part("Framing", 1000)], subUser)).rejects.toThrow(/not found/);
    await price([part("Framing", 600), part("Siding", 300), part("Roofing", 100)]);

    const lines = [part("Framing", 200), part("Siding", 150)];
    const send = async () => {
      const id = await bill(350);
      await one("update public.sub_invoices set extra_amount = 50, extra_reason = 'More' where id = $1", [id]);
      await suggest(id, lines, "Siding");
      return id;
    };
    // Extra work in the siding, approved: that trade's price goes up, and back down if it's rejected.
    const yes = await send();
    expect(await amounts(yes)).toEqual([["Framing", 200], ["Siding", 150]]);
    await expect(suggest(yes, [part("Framing", 350)])).rejects.toThrow(/already split/);
    await approve(yes);
    expect(await prices()).toEqual([600, 350, 100]);
    await run("select public.reject_sub_invoice($1, 'Wrong')", [yes]);
    expect(await prices()).toEqual([600, 300, 100]);

    // Turned down: it comes off its own trade, with nothing to fix by hand.
    const no = await send();
    await approve(no, "Not agreed");
    expect(await amounts(no)).toEqual([["Framing", 200], ["Siding", 100]]);
    expect(await prices()).toEqual([600, 300, 100]);

    // It has to add up, be the sub's own bill, and still be new. The office's split clears the note.
    const id = await bill(100);
    await expect(suggest(id, [part("Framing", 90)])).rejects.toThrow(/add up/);
    await expect(suggest(id, [part("Framing", 150), part("Siding", -50)])).rejects.toThrow(/add up/);
    const other = (await one<{ id: string }>("insert into auth.users (email) values ('other@sub.test') returning id")).id;
    await expect(suggest(id, null, null, other)).rejects.toThrow(/not found/);
    await suggest(id, null);
    expect(await note(id)).toMatchObject({ check: ["Look"] });
    await split(id, [part("Framing", 100)]);
    expect(await note(id)).toBeNull();
    await approve(id);
    await expect(suggest(id, null)).rejects.toThrow(/already split/);
  });

  it("is for staff, and stops once the bill is in QuickBooks", async () => {
    const id = await bill(100);
    await expect(split(id, [part("Framing", 100)], subUser)).rejects.toThrow(/not found/);
    await expect(run("select public.record_sub_invoice_cost($1)", [id])).rejects.toThrow(/permission denied/);
    await one("insert into public.qbo_links (entity, local_id, qbo_id) values ('sub_invoice', $1, '9')", [id]);
    await expect(split(id, [part("Framing", 100)])).rejects.toThrow(/already in QuickBooks/);
  });
});
