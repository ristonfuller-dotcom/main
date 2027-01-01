// Lien waivers: final ones, what they say, timing, a payment that comes back,
// suppliers, and never losing a signed one.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { waiversToSign, type SubInvoice } from "@/lib/subs";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const one = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
const all = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows;
const run = <T = Record<string, unknown>>(uid: string, sql: string, args: unknown[] = []) => asUser(uid, async (tx) => (await tx.query<T>(sql, args)).rows);

let owner = "", sub = "", other = "", subId = "", jobId = "", contract = "";
let n = 0;
const user = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;
const newContract = async (amount = 50000, pct = 0) =>
  (contract = (await one<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, retainage_pct, sent_at, signed_at) values ($1, $2, 'Framing', $3, $4, now(), now()) returning id", [jobId, subId, amount, pct])).id);
const bill = async (amount: number) => (await run<{ id: string }>(sub, "select public.submit_sub_invoice($1, $2, null, $3, null) as id", [contract, `W-${++n}`, amount]))[0].id;
const approve = (id: string) => run(owner, "select public.approve_sub_invoice($1)", [id]);
const words = async (id: string, kind = "conditional") => (await run<{ t: string }>(sub, "select public.lien_waiver_text($1, $2) as t", [id, kind]))[0].t;
const sign = (id: string, kind = "conditional", kept: string | null = null, owed: unknown[] = [], cleared = true) =>
  run(sub, "select public.sign_lien_waiver($1, $2, 'Pat Framer', 'Owner', $3, $4, $5::jsonb)", [id, kind, cleared, kept, JSON.stringify(owed)]);
const pay = (id: string, ref = "100") => run(owner, "update public.sub_invoices set status = 'paid', paid_date = current_date, paid_ref = $2 where id = $1", [id, ref]);
const blockers = async (id: string) => (await run<{ b: string[] }>(owner, "select public.sub_invoice_pay_blockers($1) as b", [id]))[0].b;
const inv = (id: string) => one<Record<string, unknown>>("select * from public.sub_invoices where id = $1", [id]);
const waivers = (id: string) => all("select kind, final, amount, body, voided_at, void_reason, signed_email, document_id from public.lien_waivers where sub_invoice_id = $1 order by signed_at", [id]);
const file = async (id: string, kind = "waiver") =>
  (await one<{ id: string }>("insert into public.documents (project_id, sub_invoice_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, $2, $3, 'w.pdf', 'application/pdf', 1, 'w/' || gen_random_uuid()) returning id", [jobId, id, kind])).id;

beforeAll(async () => {
  owner = await user("owner@example.com");
  await one("update public.profiles set role = 'owner' where id = $1", [owner]);
  sub = await user("frame@sub.test");
  other = await user("other@sub.test");
  subId = (await one<{ id: string }>("insert into public.subs (name, email) values ('Frame Co', 'frame@sub.test') returning id")).id;
  await one("insert into public.subs (name, email) values ('Other Co', 'other@sub.test')");
  jobId = (await one<{ id: string }>("insert into public.projects (name, status, legal_description, property_owner, lender) values ('Shop', 'active', 'Lot 4, Block 2', 'Shop LLC', 'Test Bank') returning id")).id;
  await one("update public.company_settings set require_paperwork = false, name = 'Builder LLC'");
}, 60000);
beforeEach(() => one("update public.company_settings set retainage_enabled = false"));

describe("lien waivers", () => {
  it("fills every blank in all four wordings", async () => {
    await newContract();
    const a = await bill(10000);
    const b = await bill(40000); // uses up the contract: the last one
    expect((await inv(a)).is_final).toBe(false);
    expect((await inv(b)).is_final).toBe(true);
    const c1 = await words(a);
    const c2 = await words(b);
    expect(c1).toMatch(/^CONDITIONAL WAIVER, PROGRESS PAYMENT/);
    expect(c2).toMatch(/^CONDITIONAL WAIVER, FINAL PAYMENT/);
    expect(c1).toContain("Property: Legal description: Lot 4, Block 2");
    expect(c1).toContain("Construction lender: Test Bank");
    expect(c1).toContain("- Other invoices not paid yet: #" + (await inv(b)).invoice_no + " $40,000.00");
    expect(c2).toContain("Contract with all change orders: $50,000.00. Already paid: $0.00. This last payment, with all retainage: $40,000.00. Billed and still owed after this payment: $10,000.00.");
    await approve(a); await approve(b);
    await sign(a); await pay(a); await sign(a, "unconditional");
    await sign(b); await pay(b, "ACH 7");
    const u2 = await words(b, "unconditional");
    expect(u2).toMatch(/^UNCONDITIONAL WAIVER, FINAL PAYMENT/);
    expect(u2).toContain("Total paid: $50,000.00");
    expect(u2).toContain("by direct deposit on");
    for (const t of [c1, c2, u2, (await waivers(a))[1].body as string]) expect(t).not.toMatch(/[{}]/);
    // The payer is a blank: the job's own paying company when it has one, else the company name.
    expect(u2).toContain("Paid by: Builder LLC");
    await one("alter table public.projects add column if not exists signing_company text");
    await one("update public.projects set signing_company = 'Job Co LLC' where id = $1", [jobId]);
    expect(await words(b, "unconditional")).toContain("Paid by: Job Co LLC");
    await one("update public.projects set signing_company = null where id = $1", [jobId]);
  });

  it("follows a contract billed in parts: change orders, earlier payments and work dates", async () => {
    await newContract(50000);
    const a = await bill(10000);
    await approve(a); await sign(a); await pay(a); await sign(a, "unconditional");
    // Second bill: $15,000 of contract work and $3,000 extra, for work up to 5 days ago.
    const b = (await run<{ id: string }>(sub, "select public.submit_sub_invoice($1, 'P-2', current_date, 18000, null, null, current_date - 30, current_date - 5, 3000, 'Rock') as id", [contract]))[0].id;
    const top = async () => (await words(b)).split("\n\n")[1];
    const { d } = await one<{ d: string }>("select to_char(current_date - 5, 'FMMonth FMDD, YYYY') as d");
    for (const step of ["sent", "approved"]) {
      if (step === "approved") await approve(b); // the extra becomes a change order
      expect(await top()).toContain("Contract amount, with change orders: $53,000.00");
      expect(await top()).toContain("Paid on it so far, not counting this payment: $10,000.00");
      expect(await top()).toContain("This payment: $18,000.00");
      expect(await top()).toContain(`Work through: ${d}`);
    }
    await sign(b); await pay(b, "101"); await sign(b, "unconditional");
    expect((await waivers(b))[1].body).toContain(`through ${d}`);
    // Third bill uses up the contract, so it's the final one, with the running totals.
    const c = await bill(25000);
    expect(await words(c)).toContain("Contract with all change orders: $53,000.00. Already paid: $28,000.00. This last payment, with all retainage: $25,000.00. Billed and still owed after this payment: $0.00.");
  });

  it("is for the money paid, not the bill, and the retainage release is the final one", async () => {
    await one("update public.company_settings set retainage_enabled = true");
    await newContract(20000, 10);
    const a = await bill(20000);
    expect((await inv(a)).is_final).toBe(false); // retainage is still to come
    await run(sub, "select public.set_invoice_final($1, true)", [a]);
    expect((await inv(a)).is_final).toBe(false);
    const t = await words(a);
    expect(t).toContain("This payment: $18,000.00 (invoice $20,000.00 less $2,000.00 retainage)");
    expect(t).toContain("- Retainage held so far: $2,000.00");
    await sign(a);
    await approve(a); // the real hold-back matches, so the waiver stands
    expect((await inv(a)).waiver_status).toBe("conditional");
    await pay(a); await sign(a, "unconditional");
    await run(owner, "select public.release_retainage($1)", [contract]);
    const rel = (await one<{ id: string }>("select id from public.sub_invoices where subcontract_id = $1 and is_retainage_release", [contract])).id;
    expect(await blockers(rel)).toEqual(["Lien waiver for this invoice (final)"]);
    await expect(pay(rel)).rejects.toThrow(/Lien waiver for this invoice \(final\)/);
    const f = await words(rel);
    expect(f).toContain("Already paid: $18,000.00. This last payment, with all retainage: $2,000.00. Billed and still owed after this payment: $0.00.");
    expect(f).toContain("The only things we keep are listed here: none.");
    await sign(rel);
    await pay(rel);
    expect((await inv(rel)).status).toBe("paid");
  });

  it("swaps to the final waiver when the sub says it's the last bill, and voids the one already signed", async () => {
    await newContract();
    const a = await bill(5000);
    await sign(a);
    await expect(run(other, "select public.set_invoice_final($1, true)", [a])).rejects.toThrow(/not found/);
    await run(sub, "select public.set_invoice_final($1, true)", [a]);
    expect((await inv(a)).waiver_status).toBe("none");
    expect((await waivers(a))[0].void_reason).toMatch(/type of payment changed/);
    await expect(run(sub, "select public.set_invoice_final($1, false)", [a])).rejects.toThrow(/not found/);
    await sign(a);
    const w = await waivers(a);
    expect(w).toHaveLength(2);
    expect(w[1]).toMatchObject({ final: true, voided_at: null, signed_email: "frame@sub.test" });
  });

  it("keeps open extra work and what the sub adds, on one line", async () => {
    await newContract();
    await run(sub, "select public.ask_sub_extra($1, 900, 'Extra blocking')", [contract]);
    const a = await bill(5000);
    await sign(a, "conditional", "Standby\n\n9. Fake part {payer} $400");
    const body = (await waivers(a))[0].body as string;
    expect(body).toContain("- Extra work or claims not settled yet: $900.00 for Extra blocking; Standby 9. Fake part {payer} $400");
  });

  it("won't sign numbers that changed since the sub read them", async () => {
    await newContract();
    const a = await bill(5000);
    const seen = (await one<{ h: string }>("select md5($1) as h", [await words(a)])).h;
    await run(owner, "update public.sub_invoices set amount = 4000 where id = $1", [a]);
    const go = (h: string) => run(sub, "select public.sign_lien_waiver($1, 'conditional', 'Pat', 'Owner', false, null, '[]', $2)", [a, h]);
    await expect(go(seen)).rejects.toThrow(/changed while you had it open/);
    await go((await one<{ h: string }>("select md5($1) as h", [await words(a)])).h);
  });

  it("asks for the unconditional one only once the money has landed", async () => {
    const i = (o: Partial<SubInvoice>) => ({ id: "x", status: "paid", waiver_status: "conditional", paid_date: "2026-12-07", ...o }) as SubInvoice;
    expect(waiversToSign([i({})], "2026-12-11")[0]).toMatchObject({ kind: "unconditional", due: false, lands: "2026-12-14" });
    expect(waiversToSign([i({})], "2026-12-14")[0].due).toBe(true);
    expect(waiversToSign([i({ status: "approved", waiver_status: "none", is_retainage_release: true })], "2026-12-11")[0]).toMatchObject({ kind: "conditional", due: true });
    await newContract();
    const a = await bill(5000);
    await approve(a); await sign(a); await pay(a);
    await expect(sign(a, "unconditional", null, [], false)).rejects.toThrow(/in your bank and has cleared/);
    await sign(a, "unconditional");
  });

  it("puts every bill on a returned payment back to unpaid, and voids only the unconditional waiver", async () => {
    await newContract();
    const a = await bill(5000);
    const b = await bill(6000);
    for (const x of [a, b]) { await approve(x); await sign(x); await pay(x, "777"); }
    await sign(a, "unconditional");
    await expect(run(sub, "select public.payment_came_back($1, 'NSF')", [a])).rejects.toThrow(/not found/);
    expect((await run<{ ids: string[] }>(owner, "select public.payment_came_back($1, 'NSF') as ids", [a]))[0].ids.sort()).toEqual([a, b].sort());
    expect(await inv(a)).toMatchObject({ status: "approved", paid_date: null, paid_ref: null, waiver_status: "conditional", payment_returns: 1, payment_returned_note: "NSF" });
    expect((await inv(b)).status).toBe("approved");
    expect((await waivers(a)).map((w) => [w.kind, w.void_reason])).toEqual([["conditional", null], ["unconditional", "The payment came back"]]);
    // Paid again: a fresh unconditional waiver.
    await pay(a, "778");
    await sign(a, "unconditional");
    expect(await waivers(a)).toHaveLength(3);
    await expect(run(owner, "select public.payment_came_back($1, null)", [b])).rejects.toThrow(/isn't marked paid/);
  });

  it("holds payment for a big supplier's waiver until it's in or the office lets it go", async () => {
    await newContract();
    const a = await bill(9000);
    await approve(a);
    await expect(sign(a, "conditional", null, [{ name: "Valley Lumber", amount: "lots" }])).rejects.toThrow(/name and an amount/);
    await sign(a, "conditional", null, [{ name: "Valley Lumber", amount: "8200" }, { name: "Small Co", amount: "300" }]);
    expect((await waivers(a))[0].body).toContain("is listed here: Valley Lumber $8,200.00, Small Co $300.00.");
    expect(await blockers(a)).toEqual(["Waiver from supplier: Valley Lumber"]);
    const s = await one<{ id: string }>("select id from public.supplier_waivers where sub_invoice_id = $1 and name = 'Valley Lumber'", [a]);
    await expect(run(sub, "select public.skip_supplier_waiver($1)", [s.id])).rejects.toThrow(/not found/);
    await expect(run(sub, "select public.supplier_waiver_file($1, $2)", [s.id, await file(a, "waiver")])).rejects.toThrow(/Add the signed waiver/);
    const doc = await file(a, "supplier_waiver");
    await expect(run(other, "select public.supplier_waiver_file($1, $2)", [s.id, doc])).rejects.toThrow(/Add the signed waiver/);
    await run(sub, "select public.supplier_waiver_file($1, $2)", [s.id, doc]);
    expect(await blockers(a)).toEqual([]);
    const [asked] = await run<{ id: string }>(owner, "select public.ask_supplier_waiver($1, 'Notice Supply') as id", [a]);
    expect(await blockers(a)).toEqual(["Waiver from supplier: Notice Supply"]);
    await run(owner, "select public.skip_supplier_waiver($1)", [asked.id]);
    expect(await blockers(a)).toEqual([]);
    expect(await run(other, "select id from public.supplier_waivers")).toHaveLength(0);
  });

  it("never loses or changes a signed waiver, except a test sub's", async () => {
    await newContract();
    const a = await bill(5000);
    await sign(a);
    for (const sql of ["delete from public.sub_invoices where id = $1", "delete from public.lien_waivers where sub_invoice_id = $1", "update public.lien_waivers set amount = 1 where sub_invoice_id = $1"])
      await expect(one(sql, [a])).rejects.toThrow(/kept for good|can't be changed/);
    await expect(run(owner, "delete from public.projects where id = $1", [jobId])).rejects.toThrow(/has signed papers \(.*lien waiver/);
    const b = await bill(1000);
    const doc = await file(b);
    await run(owner, "select public.record_paper_waiver($1, 'conditional', $2)", [b, doc]);
    await expect(one("delete from public.documents where id = $1", [doc])).rejects.toThrow(/signed lien waiver/);
    const [w] = await waivers(b);
    expect(w).toMatchObject({ document_id: doc, voided_at: null });
    await one("insert into public.test_logins (kind, record_id, user_id, added_by) values ('sub', $1, $2, $3)", [subId, sub, owner]);
    await run(owner, "delete from public.projects where id = $1", [jobId]);
    expect(await all("select 1 from public.lien_waivers")).toHaveLength(0);
  });
});
