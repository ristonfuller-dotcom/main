// Extra work from subs: on an invoice (one approval for both parts), denied
// without holding up the rest, taken back, and asked for before billing.
import { beforeAll, describe, expect, it } from "vitest";
import { ledger } from "@/lib/subs";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");

let owner = "";
let subUser = "";
let otherSub = "";
let client = "";
let subId = "";
let jobId = "";
let line = "";
let contract = "";
let n = 0;

const newUser = async (email: string) => (await one<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email])).id;
const one = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows[0];
const run = <T = Record<string, unknown>>(uid: string, sql: string, args: unknown[] = []) => asUser(uid, async (tx) => (await tx.query<T>(sql, args)).rows);

/** A fresh $60,000 signed contract with its own budget line. */
async function newContract() {
  line = (await one<{ id: string }>("insert into public.budget_lines (project_id, name, category, budgeted_cost, committed_cost, price) values ($1, 'Site work', 'Site work', 60000, 60000, 0) returning id", [jobId])).id;
  contract = (await one<{ id: string }>(
    "insert into public.subcontracts (project_id, sub_id, budget_line_id, title, amount, sent_at, signed_at) values ($1, $2, $3, 'Site work', 60000, now(), now()) returning id",
    [jobId, subId, line],
  )).id;
}
const bill = async (amount: number, extra = 0, reason: string | null = null, uid = subUser) =>
  (await run<{ id: string }>(uid, "select public.submit_sub_invoice($1, $2, null, $3, null, null, null, null, $4, $5) as id", [contract, `X-${++n}`, amount, extra, reason]))[0].id;
const approve = (id: string, deny: string | null = null) => run(owner, "select public.approve_sub_invoice($1, $2)", [id, deny]);
const contractAmount = async () => Number((await one<{ amount: number }>("select amount from public.subcontracts where id = $1", [contract])).amount);
const budget = async () => one<{ budgeted_cost: number; committed_cost: number }>("select budgeted_cost, committed_cost from public.budget_lines where id = $1", [line]);
const invoice = (id: string) => one<Record<string, unknown>>("select * from public.sub_invoices where id = $1", [id]);
const left = async () => {
  const { rows } = await asAdmin((db) => db.query<{ amount: number; status: "submitted"; extra_amount: number }>("select amount, status, extra_amount from public.sub_invoices where subcontract_id = $1", [contract]));
  return ledger([{ amount: await contractAmount() }], rows).remaining;
};

beforeAll(async () => {
  owner = await newUser("owner@example.com");
  await one("update public.profiles set role = 'owner' where id = $1", [owner]);
  subUser = await newUser("dirt@sub.test");
  otherSub = await newUser("other@sub.test");
  client = await newUser("client@home.test");
  subId = (await one<{ id: string }>("insert into public.subs (name, email) values ('Dirt Co', 'dirt@sub.test') returning id")).id;
  await one("insert into public.subs (name, email) values ('Other Co', 'other@sub.test') returning id");
  const clientId = (await one<{ id: string }>("insert into public.clients (name, email) values ('Client', 'client@home.test') returning id")).id;
  jobId = (await one<{ id: string }>("insert into public.projects (name, status, client_id, address, property_owner) values ('Duplex', 'active', $1, '1 Test Rd', 'Duplex LLC') returning id", [clientId])).id;
  await one("update public.company_settings set require_paperwork = false");
}, 60000);

describe("extra work on an invoice", () => {
  it("doesn't use up the contract while it waits, then one approval moves everything", async () => {
    await newContract();
    const id = await bill(20000, 3000, "Hit rock at the north wall");
    expect(await contractAmount()).toBe(60000);
    expect(await left()).toBe(43000);
    await approve(id);
    expect(await contractAmount()).toBe(63000);
    expect(await left()).toBe(43000);
    expect(await budget()).toMatchObject({ budgeted_cost: 63000, committed_cost: 63000 });
    const inv = await invoice(id);
    expect(inv).toMatchObject({ status: "approved", amount: 20000, extra_amount: 3000 });
    expect(Number((await one<{ amount: number }>("select amount from public.cost_entries where id = $1", [inv.cost_entry_id])).amount)).toBe(20000);
    const seen = await run(subUser, "select title, sub_change from public.sub_contract_changes($1)", [contract]);
    expect(seen).toEqual([{ title: "Hit rock at the north wall", sub_change: 3000 }]);
    // The job's owner never sees a change that is only between us and the sub.
    expect(await run(client, "select * from public.client_change_orders()")).toEqual([]);
  });

  it("lets a sub bill $65,000 on $60,000 only when the $5,000 is marked as extra", async () => {
    await newContract();
    await expect(bill(65000)).rejects.toThrow(/more than what is left.*\$60,000\.00.*\$5,000\.00 of it is extra/);
    await expect(bill(65000, 4000, "Rock")).rejects.toThrow(/more than what is left/);
    await expect(bill(65000, 5000, " ")).rejects.toThrow(/what the extra work was/);
    await expect(bill(1000, 2000, "Rock")).rejects.toThrow(/more than the whole invoice/);
    await expect(bill(1000, -5, "Rock")).rejects.toThrow(/how much/);
    const id = await bill(65000, 5000, "Rock");
    // The pending extra leaves nothing more to bill as contract work, but more extra is fine.
    await expect(bill(1)).rejects.toThrow(/more than what is left/);
    await bill(100, 100, "More rock");
    await approve(id);
    expect(await contractAmount()).toBe(65000);
    expect(await left()).toBe(0);
  });

  it("approves the bill without the extra: lower amount everywhere, and a new waiver", async () => {
    await newContract();
    const id = await bill(20000, 3000, "Rock");
    await run(subUser, "select public.sign_lien_waiver($1, 'conditional', 'Pat', 'Owner')", [id]);
    await one("insert into public.documents (project_id, sub_invoice_id, file_name, content_type, size_bytes, storage_path, doc_kind) values ($1, $2, 'w.pdf', 'application/pdf', 1, 'waiver-1', 'waiver')", [jobId, id]);
    await expect(approve(id, " ")).rejects.toThrow(/Say why/);
    // The waiver rule is met by the waiver that came with the bill.
    await one("update public.company_settings set require_waiver = true");
    await approve(id, "Rock was in your scope");
    await one("update public.company_settings set require_waiver = false");
    const inv = await invoice(id);
    expect(inv).toMatchObject({ status: "approved", amount: 17000, extra_amount: 0, extra_denied_amount: 3000, extra_denied_reason: "Rock was in your scope", waiver_status: "none" });
    expect(Number((await one<{ amount: number }>("select amount from public.cost_entries where id = $1", [inv.cost_entry_id])).amount)).toBe(17000);
    expect(await contractAmount()).toBe(60000);
    expect(await left()).toBe(43000);
    // The $20,000 waiver no longer counts; the new one is for $17,000.
    const [{ b }] = await run<{ b: string[] }>(owner, "select public.sub_invoice_pay_blockers($1) as b", [id]);
    expect(b).toContain("Lien waiver for this invoice");
    await run(subUser, "select public.sign_lien_waiver($1, 'conditional', 'Pat', 'Owner')", [id]);
    expect(Number((await one<{ amount: number }>("select amount from public.lien_waivers where sub_invoice_id = $1 and voided_at is null", [id])).amount)).toBe(17000);
  });

  it("won't deny the extra when there is none, or when it's the whole bill", async () => {
    await newContract();
    await expect(approve(await bill(500), "No")).rejects.toThrow(/no extra work/);
    await expect(approve(await bill(500, 500, "Rock"), "No")).rejects.toThrow(/Reject it instead/);
  });

  it("takes the extra back out when an approved bill is rejected", async () => {
    await newContract();
    const id = await bill(20000, 3000, "Rock");
    await approve(id);
    await run(owner, "select public.reject_sub_invoice($1, 'Wrong job')", [id]);
    expect(await contractAmount()).toBe(60000);
    expect(await budget()).toMatchObject({ budgeted_cost: 60000, committed_cost: 60000 });
    expect(await left()).toBe(60000);
    expect(await run(subUser, "select * from public.sub_contract_changes($1)", [contract])).toEqual([]);
  });

  it("keeps approving and the change order behind it for the office only", async () => {
    await newContract();
    const id = await bill(20000, 3000, "Rock");
    await expect(run(subUser, "select public.approve_sub_invoice($1)", [id])).rejects.toThrow();
    await expect(run(subUser, "select public.add_sub_extra($1, 5000, 'x', 'x')", [contract])).rejects.toThrow(/permission denied/);
    await expect(run(owner, "select public.add_sub_extra($1, 5000, 'x', 'x')", [contract])).rejects.toThrow(/permission denied/);
    await expect(bill(100, 100, "Rock", otherSub)).rejects.toThrow(/Contract not found/);
  });
});

describe("asking before billing", () => {
  const ask = async (amount: number, reason: string, uid = subUser) =>
    (await run<{ id: string }>(uid, "select public.ask_sub_extra($1, $2, $3) as id", [contract, amount, reason]))[0].id;
  const answer = (id: string, yes: boolean, note: string | null = null, uid = owner) => run(uid, "select public.answer_sub_extra($1, $2, $3)", [id, yes, note]);

  it("raises the contract on a yes, so it bills like normal work", async () => {
    await newContract();
    const id = await ask(3000, "Extra trench");
    await expect(ask(3000, " extra trench ")).rejects.toThrow(/already asked/);
    // The same money can't be asked for and billed as extra at once.
    await expect(bill(3000, 3000, "Extra trench")).rejects.toThrow(/already asked/);
    await answer(id, true);
    expect(await contractAmount()).toBe(63000);
    await expect(answer(id, true)).rejects.toThrow(/already approved/);
    expect(await contractAmount()).toBe(63000);
    await approve(await bill(63000));
    expect(await left()).toBe(0);
  });

  it("changes nothing on a no, and needs a reason", async () => {
    await newContract();
    const id = await ask(3000, "Extra trench");
    await expect(answer(id, false)).rejects.toThrow(/Say why/);
    await answer(id, false, "Already in your scope");
    expect(await contractAmount()).toBe(60000);
    expect((await run(subUser, "select status, answer_note from public.sub_extra_requests where id = $1", [id]))[0]).toEqual({ status: "denied", answer_note: "Already in your scope" });
  });

  it("lets the sub take it back and bill it instead", async () => {
    await newContract();
    const id = await ask(3000, "Extra trench");
    await run(subUser, "select public.withdraw_sub_extra($1)", [id]);
    await expect(answer(id, true)).rejects.toThrow(/taken back/);
    await bill(3000, 3000, "Extra trench");
  });

  it("keeps each sub to their own", async () => {
    await newContract();
    const id = await ask(3000, "Extra trench");
    await expect(ask(1, "x", otherSub)).rejects.toThrow(/Contract not found/);
    await expect(answer(id, true, null, subUser)).rejects.toThrow(/not found/);
    await expect(run(otherSub, "select public.withdraw_sub_extra($1)", [id])).rejects.toThrow();
    expect(await run(otherSub, "select * from public.sub_extra_requests")).toEqual([]);
    // Straight writes to the table are refused, whoever you are.
    await expect(run(subUser, "insert into public.sub_extra_requests (subcontract_id, sub_id, project_id, amount, reason, status) values ($1, $2, $3, 1, 'x', 'approved')", [contract, subId, jobId])).rejects.toThrow();
    const add = "insert into public.documents (project_id, extra_request_id, file_name, content_type, size_bytes, storage_path, uploaded_by) values ($1, $2, 'p.jpg', 'image/jpeg', 1, $3, auth.uid())";
    await expect(run(otherSub, add, [jobId, id, "a"])).rejects.toThrow(/row-level security/);
    await run(subUser, add, [jobId, id, "b"]);
    expect(await run(otherSub, "select * from public.documents where extra_request_id = $1", [id])).toEqual([]);
  });

  it("waits for a signed contract", async () => {
    await newContract();
    await one("update public.subcontracts set signed_at = null where id = $1", [contract]);
    await expect(ask(3000, "Extra trench")).rejects.toThrow(/sign your contract/);
  });
});
