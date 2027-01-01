// Fewer steps: the invoice and its first waiver go together, the invoice names
// the property, and the job's status follows the work.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { madeOutMissing } from "@/lib/made-out";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const one = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
const run = <T = Record<string, unknown>>(uid: string, sql: string, args: unknown[] = []) => asUser(uid, async (tx) => (await tx.query<T>(sql, args)).rows);

let sub = "", other = "", subId = "", jobId = "", contract = "";
let n = 0;
const user = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const bills = async () => Number((await one<{ n: number }>("select count(*)::int as n from public.sub_invoices where subcontract_id = $1", [contract])).n);
const preview = async (no: string, amount: number, final = false, uid = sub) =>
  (await run<{ t: string }>(uid, "select public.preview_invoice_waiver($1, $2, null, $3, '', null, null, null, 0, null, $4) as t", [contract, no, amount, final]))[0].t;
const send = async (no: string, amount: number, seen: string | null, { final = false, owed = [] as unknown[], uid = sub } = {}) =>
  (await run<{ id: string }>(uid, "select public.send_signed_invoice($1, $2, null, $3, '', null, null, null, 0, null, $4, 'Pat Framer', 'Owner', null, $5::jsonb, $6, '203.0.113.5', 'test') as id",
    [contract, no, amount, final, JSON.stringify(owed), seen]))[0].id;

beforeAll(async () => {
  const owner = await user("owner@example.com");
  await one("update public.profiles set role = 'owner' where id = $1", [owner]);
  sub = await user("frame@sub.test");
  other = await user("other@sub.test");
  subId = (await one<{ id: string }>("insert into public.subs (name, email) values ('Frame Co', 'frame@sub.test') returning id")).id;
  await one("insert into public.subs (name, email) values ('Other Co', 'other@sub.test')");
  await one("update public.company_settings set require_paperwork = false, retainage_enabled = false, name = 'Builder LLC'");
}, 60000);
beforeEach(async () => {
  jobId = (await one<{ id: string }>("insert into public.projects (name, status, address, property_owner) values ('Shop', 'active', '1 Example Rd', 'Shop LLC') returning id")).id;
  contract = (await one<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at) values ($1, $2, 'Framing', 50000, now(), now()) returning id", [jobId, subId])).id;
});

describe("an invoice and its first waiver in one step", () => {
  it("shows the waiver before anything is sent, and leaves nothing behind", async () => {
    const t = await preview(`S-${++n}`, 12000);
    expect(t).toMatch(/^CONDITIONAL WAIVER, PROGRESS PAYMENT/);
    expect(t).toContain("This payment: $12,000.00");
    expect(t).toContain("Property owner: Shop LLC");
    expect(await bills()).toBe(0);
    expect(await preview(`S-${n}`, 12000, true)).toMatch(/^CONDITIONAL WAIVER, FINAL PAYMENT/);
  });

  it("sends and signs exactly what was on screen", async () => {
    const no = `S-${++n}`;
    const t = await preview(no, 12000);
    const id = await send(no, 12000, md5(t), { owed: [{ name: "Valley Lumber", amount: 8200 }] });
    const w = await one<Record<string, unknown>>("select * from public.lien_waivers where sub_invoice_id = $1", [id]);
    expect(w).toMatchObject({ kind: "conditional", signed_name: "Pat Framer", signed_title: "Owner", signed_ip: "203.0.113.5" });
    expect(w.body).toContain("Valley Lumber $8,200.00");
    expect(await one("select status, waiver_status from public.sub_invoices where id = $1", [id])).toMatchObject({ status: "submitted", waiver_status: "conditional" });
    expect(await one("select name from public.supplier_waivers where sub_invoice_id = $1", [id])).toMatchObject({ name: "Valley Lumber" });
    // The second one still waits for the money.
    await expect(run(sub, "select public.sign_lien_waiver($1, 'unconditional', 'Pat', 'Owner', true)", [id])).rejects.toThrow(/only after you've been paid/);
    await expect(preview(no, 100)).rejects.toThrow(/already sent/);
  });

  it("is signed by the sub's legal name, like the contract", async () => {
    await one("update public.subs set legal_name = 'Frame Company LLC' where id = $1", [subId]);
    expect(await preview(`S-${++n}`, 500)).toContain("Signed by: Frame Company LLC\n");
    await one("update public.subs set legal_name = null where id = $1", [subId]);
    expect(await preview(`S-${n}`, 500)).toContain("Signed by: Frame Co\n");
  });

  it("sends neither when the waiver can't be signed", async () => {
    const no = `S-${++n}`;
    const t = await preview(no, 12000);
    await expect(send(no, 13000, md5(t))).rejects.toThrow(/numbers on this waiver changed/);
    await expect(send(no, 12000, null)).rejects.toThrow(/Read the lien waiver/);
    await expect(send(no, 12000, md5(t), { owed: [{ name: "", amount: 5 }] })).rejects.toThrow(/name and an amount/);
    expect(await bills()).toBe(0);
  });

  it("is only for the contract's own sub, with the property filled in", async () => {
    await expect(preview(`S-${++n}`, 100, false, other)).rejects.toThrow(/Contract not found/);
    await expect(send(`S-${n}`, 100, "x", { uid: other })).rejects.toThrow(/Contract not found/);
    await one("update public.projects set property_owner = null where id = $1", [jobId]);
    await expect(preview(`S-${n}`, 100)).rejects.toThrow(/property owner/);
    const to = (uid: string) => run<Record<string, unknown>>(uid, "select * from public.sub_invoice_to() where project_id = $1", [jobId]);
    expect(await to(sub)).toEqual([{ project_id: jobId, property_owner: null, address: "1 Example Rd", waiver_ready: false }]);
    expect(await to(other)).toEqual([]);
  });
});

describe("who the invoice is made out to", () => {
  const to = { property_owner: "Harbor Example, LLC", address: "1200 N. Example Street, Wasilla, AK 99654" };
  it("finds the owner and the street however they're written", () => {
    expect(madeOutMissing("INVOICE 12 Bill to: HARBOR EXAMPLE L.L.C. 1200 North Example St Wasilla Total $500.00", to)).toEqual([]);
    expect(madeOutMissing("INVOICE 12 Bill to: Builder LLC 1200 N Example St., Wasilla Total $500.00", to)).toEqual(["owner"]);
    expect(madeOutMissing("INVOICE 12 Bill to: Harbor Example LLC, 11200 N Example St Total $500.00", to)).toEqual(["address"]);
  });
  it("says nothing when it can't tell", () => {
    expect(madeOutMissing("", to)).toBeNull();
    expect(madeOutMissing("An invoice with plenty of words on it", { property_owner: null, address: "Lot 4, Block 2" })).toBeNull();
  });
  it("is noted once, by the bill's own sub", async () => {
    const no = `S-${++n}`;
    const id = await send(no, 500, md5(await preview(no, 500)));
    const note = (uid: string, v: string) => run(uid, `select public.note_invoice_made_out($1, '${v}')`, [id]);
    const now = async () => (await one<{ m: string[] | null }>("select made_out_missing as m from public.sub_invoices where id = $1", [id])).m;
    await note(other, "{owner}");
    expect(await now()).toBeNull();
    await note(sub, "{owner}");
    await note(sub, "{}");
    expect(await now()).toEqual(["owner"]);
    await expect(note(sub, "{lender}")).rejects.toThrow(/owner or address/);
  });
});

describe("the job's status", () => {
  const status = async () => (await one<{ s: string }>("select status as s from public.projects where id = $1", [jobId])).s;
  const set = (s: string) => one("update public.projects set status = $2 where id = $1", [jobId, s]);
  it("stays in planning when a sub signs, and is Building once work starts", async () => {
    await set("lead");
    await one("insert into public.scopes (project_id, title, status) values ($1, 'Roof', 'draft')", [jobId]);
    expect(await status()).toBe("lead");
    await one("update public.scopes set status = 'bidding' where project_id = $1", [jobId]);
    const c = (await one<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, sent_at) values ($1, $2, 'Roof', 100, now()) returning id", [jobId, subId])).id;
    const t = (await one<{ id: string }>("insert into public.schedule_tasks (project_id, name, start_date, end_date) values ($1, 'Roof', current_date, current_date) returning id", [jobId])).id;
    expect(await status()).toBe("bidding");
    await one("update public.subcontracts set signed_at = now(), signed_name = 'Pat' where id = $1", [c]);
    expect(await status()).toBe("signed");
    await one("update public.schedule_tasks set percent_complete = 10 where id = $1", [t]);
    expect(await status()).toBe("active");
  });
  it("never moves a job back", async () => {
    for (const s of ["punch_list", "done", "lost"]) {
      await set(s);
      await one("insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at) values ($1, $2, 'More', 100, now(), now())", [jobId, subId]);
      await one("insert into public.schedule_tasks (project_id, name, start_date, end_date, status) values ($1, 'More', current_date, current_date, 'in_progress')", [jobId]);
      expect(await status()).toBe(s);
    }
  });
});
