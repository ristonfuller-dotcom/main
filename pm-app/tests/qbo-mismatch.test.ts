// The QuickBooks mismatch alarm: says so when a bill or payment differs, stays quiet otherwise.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));
vi.mock("@/lib/sub-emails", () => ({ emailInvoiceStatus: vi.fn() }));

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.SESSION_SECRET = "test-secret-at-least-16-chars";

import { createLocalClient, localSignIn } from "@/lib/local/client";
import { asAdmin } from "@/lib/local/db";
import { qboClient } from "@/lib/qbo";
import { checkMismatches, findMismatches, type BookBill, type Compare, type OurBill } from "@/lib/qbo-mismatch";
import { seal } from "@/lib/qbo-secret";
import { pullPaymentsFromQuickBooks } from "@/lib/qbo-sync";

const our = (x: Partial<OurBill> = {}): OurBill => ({ id: "a", sub: "Example Paving", job: "Example job", number: "101", date: "2027-01-05", amount: 1000, status: "approved", qboId: "9", sendError: null, ...x });
const bill = (x: Partial<BookBill> = {}, job: { value: string; name?: string } | null = { value: "50", name: "Example job" }): BookBill => ({
  Id: "9", TotalAmt: 1000, Balance: 1000, TxnDate: "2027-01-05", DocNumber: "101", VendorRef: { value: "70", name: "Example Paving" },
  Line: [{ Amount: 1000, AccountBasedExpenseLineDetail: job ? { CustomerRef: job } : {} }], ...x,
});
const find = (ours: OurBill[], theirs: BookBill[], x: Partial<Compare> = {}) =>
  findMismatches({ ours, theirs, orphans: [], vendorIds: new Map([["example paving", "70"]]), jobIds: new Map([["example job", "50"]]), autoSend: false, ...x });

describe("comparing a bill with QuickBooks", () => {
  it("says nothing when they match, paid or not", () => {
    expect(find([our()], [bill()])).toEqual([]);
    expect(find([our({ status: "paid" })], [bill({ Balance: 0 })])).toEqual([]);
  });
  it("doesn't nag about a sub or job renamed in QuickBooks", () => {
    expect(find([our()], [bill({ VendorRef: { value: "70", name: "New Name LLC" } }, { value: "50", name: "New job name" })], { vendorIds: new Map(), jobIds: new Map() })).toEqual([]);
  });
  it.each([
    ["a different amount", our(), bill({ TotalAmt: 900, Balance: 900 }), /\$1,000\.00 here, \$900\.00 in QuickBooks/],
    ["another vendor", our(), bill({ VendorRef: { value: "71", name: "Other Co" } }), /under Other Co/],
    ["another job", our(), bill({}, { value: "51", name: "Client:Second job" }), /on Second job\./],
    ["no job", our(), bill({}, null), /tagged to a job/],
    ["paid here only", our({ status: "paid" }), bill(), /still shows \$1,000\.00 owed/],
    ["partly paid there", our(), bill({ Balance: 600 }), /\$400\.00 of \$1,000\.00 already paid/],
    ["rejected here", our({ status: "rejected" }), bill(), /Not approved here/],
    ["voided there", our(), bill({ TotalAmt: 0, Balance: 0 }), /deleted or voided/],
  ])("catches %s", (_n, o, b, problem) => {
    const r = find([o], [b]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "fix", problem: expect.stringMatching(problem) });
  });
  it("catches a deleted bill, and stays quiet when it's gone from both", () => {
    expect(find([our()], [])[0].problem).toMatch(/deleted or voided/);
    expect(find([our({ status: "rejected" })], [])).toEqual([]);
    expect(find([], [], { orphans: [{ id: "x", qboId: "9" }] })).toEqual([]);
    expect(find([], [bill()], { orphans: [{ id: "x", qboId: "9" }] })[0].problem).toMatch(/Deleted here/);
  });
  it("offers to bring in a payment only when the amounts agree", () => {
    expect(find([our()], [bill({ Balance: 0 })])[0].kind).toBe("paid");
    const off = find([our()], [bill({ TotalAmt: 900, Balance: 0 })]);
    expect(off).toHaveLength(1);
    expect(off[0].kind).toBe("fix");
  });
  it("says to void a payment that came back, instead of just bringing it in", () => {
    expect(find([our({ cameBack: true })], [bill({ Balance: 0 })])).toMatchObject([{ kind: "paid", problem: expect.stringMatching(/came back/), fix: expect.stringMatching(/^Void/) }]);
    expect(find([our({ cameBack: true })], [bill()])).toEqual([]);
  });
  it("catches the same bill twice, but not two bills that only look alike", () => {
    expect(find([our()], [bill(), bill({ Id: "10" })])).toMatchObject([{ qbo_id: "10", problem: expect.stringMatching(/twice/) }]);
    expect(find([our()], [bill(), bill({ Id: "10", DocNumber: "102" })])).toEqual([]);
    expect(find([our(), our({ id: "b", qboId: "10" })], [bill(), bill({ Id: "10" })])).toEqual([]);
  });
  it("offers to link a bill typed into QuickBooks by hand, before or after ours was deleted", () => {
    const typed = bill({ Id: "10" });
    for (const o of [our({ qboId: null }), our()]) expect(find([o], [typed])).toMatchObject([{ kind: "link", local_id: "a", qbo_id: "10" }]);
    // Two of ours, one sent: the typed one belongs to the other, and isn't called a double.
    expect(find([our(), our({ id: "b", qboId: null })], [bill(), typed])).toMatchObject([{ kind: "link", local_id: "b", qbo_id: "10" }]);
  });
  it("leaves a bill waiting to be sent alone, unless it should have gone by now", () => {
    const o = our({ qboId: null });
    expect(find([o], [])).toEqual([]);
    expect(find([o], [], { autoSend: true })[0].problem).toMatch(/isn't in QuickBooks/);
    expect(find([{ ...o, sendError: "No Paving account." }], [])[0].problem).toMatch(/No Paving account/);
    expect(find([{ ...o, status: "paid" }], [])[0].problem).toMatch(/never went/);
  });
});

// The app's own database and QuickBooks client; only the network is pretend.
describe("reading, saving and showing it", () => {
  type Db = Parameters<typeof checkMismatches>[0];
  const q = async <T,>(sql: string, v: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, v))).rows;
  const as = async (email: string) => {
    await localSignIn(email);
    return (await createLocalClient()) as unknown as Db;
  };
  const list = () => q<{ problem: string; hidden: boolean }>("select problem, hidden from public.qbo_mismatches order by problem");
  let books: BookBill[] = [];
  let calls: { method: string; query: string }[] = [];
  let down = false;
  let payments: unknown[] = [];
  let sent = "";
  let elsewhere = "";

  beforeAll(async () => {
    Object.assign(process.env, { QBO_CLIENT_ID: "id", QBO_CLIENT_SECRET: "secret", QBO_REDIRECT_URI: "https://jobs.example.com/qbo" });
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
      const query = new URL(url).searchParams.get("query") ?? "";
      calls.push({ method: init?.method ?? "GET", query });
      if (down) return Response.json({ Fault: { Error: [{ Message: "Down" }] } }, { status: 500 });
      const answer: Record<string, unknown[]> = {
        Bill: query.includes("Id IN") ? books.filter((b) => query.includes(`'${b.Id}'`)) : books,
        BillPayment: payments,
        Vendor: [{ Id: "70", DisplayName: "Example Paving" }],
        Customer: [{ Id: "50", DisplayName: "Example job" }],
      };
      const entity = /from (\w+)/.exec(query)![1];
      return Response.json({ QueryResponse: { [entity]: answer[entity] ?? [] } });
    });
    await as("owner@example.com");
    const [{ id: sub }] = await q<{ id: string }>("insert into public.subs (name) values ('Example Paving') returning id");
    const add = async (job: string) => {
      const [{ id: p }] = await q<{ id: string }>("insert into public.projects (name, status) values ($1, 'active') returning id", [job]);
      const [{ id: c }] = await q<{ id: string }>("insert into public.subcontracts (project_id, sub_id, title, amount, sent_at, signed_at) values ($1, $2, 'Paving', 5000, now(), now()) returning id", [p, sub]);
      const [{ id }] = await q<{ id: string }>("insert into public.sub_invoices (subcontract_id, sub_id, project_id, invoice_no, invoice_date, amount, retainage_held, status) values ($1, $2, $3, '101', '2027-01-05', 1100, 100, 'approved') returning id", [c, sub, p]);
      return { p, id };
    };
    const a = await add("Example job");
    const b = await add("Left out job");
    sent = a.id;
    elsewhere = b.id;
    await q("insert into public.qbo_links (entity, local_id, qbo_id) values ('sub_invoice', $1, '9'), ('sub_invoice', $2, '404')", [sent, elsewhere]);
    await q("insert into public.qbo_connection (realm_id, access_token, refresh_token, access_expires_at, left_out_job_ids) values ($1, $1, $1, now() + interval '1 hour', array[$2::uuid])", [seal("1", "secret"), b.p]);
  }, 60000);
  beforeEach(() => {
    books = [bill()];
    calls = [];
    down = false;
  });

  it("compares the amount less retainage, skips a job left out in Settings, and only ever reads", async () => {
    expect(await checkMismatches(await as("owner@example.com"))).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => c.query).join()).not.toContain("'404'");
  });

  it("keeps the last list when QuickBooks doesn't answer", async () => {
    const db = await as("owner@example.com");
    books = [bill({ TotalAmt: 900, Balance: 900 })];
    expect(await checkMismatches(db)).toBe(1);
    down = true;
    await expect(checkMismatches(db)).rejects.toThrow(/Down/);
    expect(await list()).toHaveLength(1);
  });

  it("keeps one marked fine out of the way until its figures change", async () => {
    const db = await as("owner@example.com");
    await db.from("qbo_mismatches").update({ hidden: true }).eq("hidden", false);
    books = [bill({ TotalAmt: 900, Balance: 900 })];
    await checkMismatches(db);
    expect(await list()).toMatchObject([{ hidden: true }]);
    books = [bill({ TotalAmt: 800, Balance: 800 })];
    await checkMismatches(db);
    expect(await list()).toMatchObject([{ hidden: false, problem: expect.stringContaining("$800.00") }]);
  });

  it("drops what it said about a bill that changes here, and asks to compare again", async () => {
    await q("update public.sub_invoices set amount = 900 where id = $1", [sent]);
    expect(await list()).toEqual([]);
    expect(await q("select bills_checked_at from public.qbo_connection")).toEqual([{ bills_checked_at: null }]);
    books = [bill({ TotalAmt: 800, Balance: 800 })];
    expect(await checkMismatches(await as("owner@example.com"))).toBe(0);
    await q("update public.sub_invoices set amount = 1100 where id = $1", [sent]);
  });

  it("is only for owners", async () => {
    books = [bill({ TotalAmt: 900, Balance: 900 })];
    await checkMismatches(await as("owner@example.com"));
    const db = await as("crew@example.com");
    await q("update public.profiles set role = 'crew' where email = 'crew@example.com'");
    expect((await db.from("qbo_mismatches").select("*")).data).toEqual([]);
    expect((await db.rpc("apply_qbo_mismatches", { p_rows: [] })).error?.message).toMatch(/Only an owner/);
    expect(await list()).toHaveLength(1);
  });

  it("doesn't take a voided bill for a paid one", async () => {
    books = [bill({ TotalAmt: 0, Balance: 0 })];
    const db = await as("owner@example.com");
    const r = await pullPaymentsFromQuickBooks(db, await qboClient(db));
    expect(r.bills).toBe(0);
    expect(await q("select status from public.sub_invoices where id = $1", [sent])).toEqual([{ status: "approved" }]);
  });

  it("doesn't bring back a payment that bounced, only the one that replaced it", async () => {
    const db = await as("owner@example.com");
    await q("update public.company_settings set require_paperwork = false, require_pay_waivers = false");
    expect((await db.from("sub_invoices").update({ status: "paid", paid_date: "2027-01-06", paid_ref: "100" }).eq("id", sent)).error).toBeNull();
    expect((await db.rpc("payment_came_back", { p_invoice_id: sent, p_note: "NSF" })).error).toBeNull();
    books = [bill({ Balance: 0 })];
    const paidOn = (day: string, no: string) => ({ Id: no, TxnDate: day, DocNumber: no, PayType: "Check", Line: [{ LinkedTxn: [{ TxnId: "9", TxnType: "Bill" }] }] });
    const returned = await q<{ d: string }>("select (payment_returned_at::date + 1)::text as d from public.sub_invoices where id = $1", [sent]);
    payments = [paidOn("2026-01-06", "100")];
    await checkMismatches(db);
    expect(await list()).toMatchObject([{ problem: expect.stringContaining("came back") }]);
    const old = await pullPaymentsFromQuickBooks(db, await qboClient(db));
    expect(old.bills).toBe(0);
    expect(old.errors.join()).toMatch(/Void that payment/);
    payments = [paidOn(returned[0].d, "101")];
    expect((await pullPaymentsFromQuickBooks(db, await qboClient(db))).bills).toBe(1);
    expect(await checkMismatches(db)).toBe(0);
    expect(await q("select status, paid_ref from public.sub_invoices where id = $1", [sent])).toEqual([{ status: "paid", paid_ref: "101" }]);
  });
});
