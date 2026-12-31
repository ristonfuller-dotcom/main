// Every sub invoice belongs to a job and a contract that was sent to that sub.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");

let sub = "";
let otherSub = "";
let bidder = "";
let subId = "";
let job = "";
let n = 0;

const one = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
const id = async (sql: string, args: unknown[] = []) => (await one<{ id: string }>(sql, args)).id;
const run = <T = Record<string, unknown>>(uid: string, sql: string, args: unknown[] = []) => asUser(uid, async (tx) => (await tx.query<T>(sql, args)).rows);
const contract = (sent: boolean, signed: boolean, signRequired = true) =>
  id(
    `insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at, sign_required)
     values ($1, $2, 'Framing', 10000, case when $3::boolean then now() end, case when $4::boolean then now() end, $5) returning id`,
    [job, subId, sent, signed, signRequired],
  );
const bill = (uid: string, c: string | null) => run<{ id: string }>(uid, "select public.submit_sub_invoice($1, $2, null, 500, null) as id", [c, `N-${++n}`]);
let f = 0;
const file = (uid: string, s: string, kind: string) =>
  run(uid, "insert into public.documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'c.pdf', 'application/pdf', 9, $3)", [s, kind, `subs/${++f}.pdf`]);
const signRule = (on: boolean) => one("update public.company_settings set require_signed_contract = $1", [on]);

beforeAll(async () => {
  const user = (email: string) => id("insert into auth.users (email) values ($1) returning id", [email]);
  // The first account is the owner, so make one before the subs.
  await user("owner@example.com");
  sub = await user("frame@sub.test");
  otherSub = await user("other@sub.test");
  bidder = await user("bidder@sub.test");
  subId = await id("insert into public.subs (name, email) values ('Frame Co', 'frame@sub.test') returning id");
  await id("insert into public.subs (name, email) values ('Other Co', 'other@sub.test') returning id");
  await id("insert into public.subs (name, email) values ('Bidder Co', 'bidder@sub.test') returning id");
  job = await id("insert into public.projects (name, status) values ('Duplex', 'active') returning id");
  await one("update public.company_settings set require_paperwork = false");
}, 60000);

describe("a sub invoice needs a job and a contract assigned to that sub", () => {
  it("files a signed contract's invoice under that contract, job and sub", async () => {
    const c = await contract(true, true);
    const [inv] = await bill(sub, c);
    expect(await one("select subcontract_id, project_id, sub_id from public.sub_invoices where id = $1", [inv.id])).toEqual({ subcontract_id: c, project_id: job, sub_id: subId });
  });

  it("refuses no contract, and someone else's contract", async () => {
    const c = await contract(true, true);
    await expect(bill(sub, null)).rejects.toThrow("Contract not found");
    await expect(bill(otherSub, c)).rejects.toThrow("Contract not found");
    await expect(bill(bidder, c)).rejects.toThrow("Contract not found");
  });

  it("refuses a contract they haven't signed", async () => {
    await expect(bill(sub, await contract(true, false))).rejects.toThrow("Please sign your contract");
  });

  it("refuses a draft that was never sent, even with the signature rule off", async () => {
    await expect(bill(sub, await contract(false, false))).rejects.toThrow("Contract not found");
    await expect(bill(sub, await contract(false, false, false))).rejects.toThrow("Contract not found");
    await signRule(false);
    try {
      await expect(bill(sub, await contract(false, false))).rejects.toThrow("Contract not found");
      expect(await bill(sub, await contract(true, false))).toHaveLength(1);
    } finally {
      await signRule(true);
    }
  });

  it("refuses an invoice or an invoice file written around the form", async () => {
    const c = await contract(true, true);
    await expect(run(sub, "insert into public.sub_invoices (subcontract_id, sub_id, project_id, amount) values ($1, $2, $3, 5)", [c, subId, job])).rejects.toThrow(/row-level security/);
    await expect(run(sub, "insert into public.documents (project_id, file_name, content_type, size_bytes, storage_path, uploaded_by) values ($1, 'invoice.pdf', 'application/pdf', 9, 'x/invoice.pdf', $2)", [job, sub])).rejects.toThrow(/row-level security/);
  });

  it("refuses while any paperwork is missing or expired, and opens again once it's good", async () => {
    const c = await contract(true, true);
    const paper = (sql: string) => one(`update public.subs set ${sql} where id = $1`, [subId]);
    await one("update public.company_settings set require_paperwork = true");
    try {
      await paper("insurance_expires = current_date + 30, workers_comp_expires = current_date + 30, w9_received = true");
      await expect(bill(sub, c)).rejects.toThrow(/we have the date, send the file/);
      await file(sub, subId, "insurance");
      expect(await bill(sub, c)).toHaveLength(1);
      await paper("insurance_expires = current_date - 1");
      await expect(bill(sub, c)).rejects.toThrow(/Liability insurance \(expired/);
      await paper("insurance_expires = current_date + 30, workers_comp_expires = current_date - 1");
      await expect(bill(sub, c)).rejects.toThrow(/Workers comp \(expired/);
      await paper("workers_comp_expires = current_date + 30, w9_received = false");
      await expect(bill(sub, c)).rejects.toThrow(/W-9/);
      await paper("w9_received = true");
      expect(await bill(sub, c)).toHaveLength(1);
    } finally {
      await one("update public.company_settings set require_paperwork = false");
    }
  });
});

describe("the insurance certificate itself", () => {
  let user = "";
  let me = "";
  let c = "";
  const noFile = async () => (await run<{ m: string[] }>(user, "select public.sub_certificates_missing($1) as m", [me]))[0].m;
  const save = (ins: string | null, wc: string | null, exempt: boolean | null) => run(user, "select public.sub_update_paperwork($1, $2, $3)", [ins, wc, exempt]);
  const age = () => one("update public.documents set created_at = now() - interval '300 days' where sub_id = $1", [me]);
  const start = async (name: string) => {
    user = await id("insert into auth.users (email) values ($1) returning id", [`${name}@cert.test`]);
    // The login is made before the sub record here, so link it by hand.
    me = await id("insert into public.subs (name, email, w9_received) values ($1, $2, true) returning id", [name, `${name}@cert.test`]);
    await one("update public.profiles set role = 'sub', sub_id = $1 where id = $2", [me, user]);
    c = await id("insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at) values ($1, $2, 'Work', 10000, now(), now()) returning id", [job, me]);
  };
  beforeAll(() => one("update public.company_settings set require_paperwork = true"));

  it("no employees: one certificate is all it takes, and nothing about workers comp", async () => {
    await start("solo");
    await save("2099-01-01", null, true);
    expect(await noFile()).toHaveLength(1);
    await expect(bill(user, c)).rejects.toThrow(/Liability insurance certificate/);
    await file(user, me, "insurance");
    expect(await noFile()).toEqual([]);
    expect(await bill(user, c)).toHaveLength(1);
  });

  it("one certificate covers both, the first time and at renewal", async () => {
    await start("both");
    await file(user, me, "insurance");
    await save("2098-01-01", "2098-01-01", false);
    expect(await bill(user, c)).toHaveLength(1);
    // A year on: new dates alone aren't enough, one new certificate is.
    await age();
    await save("2099-01-01", "2099-01-01", false);
    expect(await noFile()).toHaveLength(2);
    await expect(bill(user, c)).rejects.toThrow(/your new certificate/);
    await save("2098-06-01", null, null); // moving it back a little doesn't get around it
    expect(await noFile()).toHaveLength(2);
    await file(user, me, "insurance");
    expect(await noFile()).toEqual([]);
    expect(await bill(user, c)).toHaveLength(1);
  });

  it("separate workers comp: renewing it doesn't ask for the liability certificate again", async () => {
    await start("split");
    await file(user, me, "insurance");
    await file(user, me, "workers_comp");
    await save("2099-01-01", "2098-01-01", false);
    await age();
    await save(null, "2099-01-01", false);
    expect(await noFile()).toEqual([expect.stringMatching(/^Workers comp/)]);
    await file(user, me, "workers_comp");
    expect(await noFile()).toEqual([]);
  });

  it("doesn't add anything to paying a bill that's already in, or show one sub's paperwork to another", async () => {
    await start("nofile");
    await save("2099-01-01", null, true);
    expect((await run<{ m: string[] }>(user, "select public.sub_paperwork_missing($1) as m", [me]))[0].m).toEqual([]);
    expect(await run(otherSub, "select public.sub_certificates_missing($1) as m", [me])).toEqual([{ m: null }]);
  });
});
