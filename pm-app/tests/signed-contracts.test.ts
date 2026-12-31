// Signed contracts stay as signed: the saved page, the locks, the job delete
// block, signing proof, and changes a sub has to agree to.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const { subcontractPdf, ownerContractPdf } = await import("@/lib/contract-pdf");
const { signaturesOf } = await import("@/lib/contract");

type Row = Record<string, unknown>;
const admin = async <T = Row>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows;
const as = async <T = Row>(uid: string, sql: string, args: unknown[] = []) => (await asUser(uid, (tx) => tx.query<T>(sql, args))).rows;
const newUser = async (email: string) => (await admin<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]))[0].id;

let staff = "", sub = "", otherSub = "", client = "", subId = "", clientId = "", job = "", line = "", contract = "";
type Page = { doc: Record<string, never> & { amount: number; changes: number; title: string; retainage_pct: number; sub: { name: string }; company: { name: string; license_no: string | null }; job: { name: string; address: string }; schedule: unknown[] }; seen: string };
const page = async (uid: string, id = contract, fn = "subcontract_doc") => (await as<Record<string, Page>>(uid, `select ${fn}($1)`, [id]))[0][fn];
const newJob = async (name: string) => (await admin<{ id: string }>("insert into projects (name, address, client_id, status) values ($1, '1 Test Road', $2, 'active') returning id", [name, clientId]))[0].id;
const newContract = async (project: string, amount = 10000) =>
  (await admin<{ id: string }>("insert into subcontracts (project_id, sub_id, budget_line_id, title, amount, scope_of_work, sent_at) values ($1, $2, null, 'Framing', $3, 'Frame it', now()) returning id", [project, subId, amount]))[0].id;
const amountOf = async (id = contract) => Number((await admin<{ amount: string }>("select amount from subcontracts where id = $1", [id]))[0].amount);

beforeAll(async () => {
  staff = await newUser("staff@example.com");
  await admin("update profiles set role = 'owner' where id = $1", [staff]);
  sub = await newUser("pat@framing.test");
  otherSub = await newUser("kim@wiring.test");
  client = await newUser("jane@client.test");
  subId = (await admin<{ id: string }>("insert into subs (name, email) values ('Pat Framing', 'pat@framing.test') returning id"))[0].id;
  await admin("insert into subs (name, email) values ('Kim Wiring', 'kim@wiring.test')");
  clientId = (await admin<{ id: string }>("insert into clients (name, email) values ('Jane Client', 'jane@client.test') returning id"))[0].id;
  await admin("update company_settings set name = 'Test Builder LLC', license_no = 'REG-1', retainage_enabled = false");
  job = await newJob("Test duplex");
  line = (await admin<{ id: string }>("insert into budget_lines (project_id, name, category, budgeted_cost, committed_cost, price) values ($1, 'Framing', 'Framing', 10000, 10000, 0) returning id", [job]))[0].id;
  contract = await newContract(job);
  await admin("update subcontracts set budget_line_id = $1 where id = $2", [line, contract]);
}, 60000);

describe("signed contracts", () => {
  it("shows the page only to staff and the sub it's with", async () => {
    expect((await page(sub)).doc.title).toBe("Framing");
    expect((await page(staff)).doc.company).toMatchObject({ name: "Test Builder LLC", license_no: "REG-1" });
    expect(await page(otherSub)).toBeNull();
    expect(await page(client)).toBeNull();
    // The pieces underneath can't be called directly.
    await expect(as(sub, "select contract_company($1)", [job])).rejects.toThrow(/permission denied/);
    await expect(as(sub, "select count_signed_papers($1)", [job])).rejects.toThrow(/permission denied/);
    await expect(as(staff, "select apply_change_order($1, 'x', true)", [job])).rejects.toThrow(/permission denied/);
  });

  it("drops our signature when the wording changes, and won't take the sub's on a version they didn't read", async () => {
    await as(staff, "update subcontracts set company_signed_name = 'Sam Staff', company_signed_title = 'Manager', company_signed_at = now() where id = $1", [contract]);
    const { seen } = await page(sub);
    await as(staff, "update subcontracts set scope_of_work = 'Frame it and sheathe it' where id = $1", [contract]);
    expect((await admin("select company_signed_at from subcontracts where id = $1", [contract]))[0].company_signed_at).toBeNull();
    await as(staff, "update subcontracts set company_signed_name = 'Sam Staff', company_signed_title = 'Manager', company_signed_at = now() where id = $1", [contract]);
    await expect(as(sub, "select sign_subcontract($1, 'Pat', 'Owner', $2)", [contract, seen])).rejects.toThrow(/changed while you had it open/);
    await as(sub, "select sign_subcontract($1, 'Pat Framer', 'Owner', $2, '1.2.3.4', 'phone')", [contract, (await page(sub)).seen]);
    const [c] = await admin("select signed_name, signed_title, signed_how, signed_ip, signed_user_agent, company_signed_name from subcontracts where id = $1", [contract]);
    expect(c).toEqual({ signed_name: "Pat Framer", signed_title: "Owner", signed_how: "portal", signed_ip: "1.2.3.4", signed_user_agent: "phone", company_signed_name: "Sam Staff" });
  });

  it("keeps the page as signed when names, addresses and dates change later", async () => {
    const before = await page(sub);
    await admin("update subs set name = 'Renamed Framing', phone = '555' where id = $1", [subId]);
    await admin("update projects set name = 'Renamed job', address = 'Elsewhere' where id = $1", [job]);
    await admin("update company_settings set name = 'Renamed Builder', retainage_enabled = true");
    await admin("insert into schedule_tasks (project_id, sub_id, name, start_date, end_date) values ($1, $2, 'Framing', current_date, current_date)", [job, subId]);
    expect(await page(sub)).toEqual(before);
    await admin("update company_settings set name = 'Test Builder LLC', retainage_enabled = false");
  });

  it("locks price, signatures and retainage, and can't be deleted", async () => {
    const edit = (set: string) => as(staff, `update subcontracts set ${set} where id = $1`, [contract]);
    await expect(edit("amount = 1")).rejects.toThrow(/price is locked/);
    await expect(edit("signed_name = 'Someone Else'")).rejects.toThrow(/locked/);
    await expect(edit("signed_at = null")).rejects.toThrow(/locked/);
    await expect(edit("signed_doc = '{}'")).rejects.toThrow(/locked/);
    await expect(edit("company_signed_name = 'Someone Else'")).rejects.toThrow(/locked/);
    await expect(edit("retainage_pct = 10")).rejects.toThrow(/can't go up/);
    await expect(as(staff, "delete from subcontracts where id = $1", [contract])).rejects.toThrow(/can't be deleted/);
  });

  it("holds a change until the sub agrees, then moves the contract and the budget", async () => {
    const ask = async (title: string, amount: number) => (await as<{ ask_sub_change: string }>(staff, "select ask_sub_change($1, $2, null, $3)", [contract, title, amount]))[0].ask_sub_change;
    const id = await ask("Extra blocking", 500);
    expect(await amountOf()).toBe(10000);
    // Can't be slipped through, edited, or seen by the job's client.
    await expect(as(staff, "select approve_change_order($1, 'Staff')", [id])).rejects.toThrow(/hasn't agreed/);
    await expect(as(staff, "update change_orders set sub_change = 5 where id = $1", [id])).rejects.toThrow(/can't be edited/);
    expect(await as(client, "select * from client_change_orders()")).toHaveLength(0);
    expect(await as(otherSub, "select * from sub_changes_to_answer()")).toHaveLength(0);
    await expect(as(otherSub, "select answer_sub_change($1, true, 'Kim')", [id])).rejects.toThrow(/not found/);
    const [w] = await as(sub, "select * from sub_changes_to_answer()");
    expect(w).toMatchObject({ title: "Extra blocking", sub_change: 500 });
    await as(sub, "select answer_sub_change($1, true, 'Pat Framer', null, '1.2.3.4', 'phone')", [id]);
    expect(await amountOf()).toBe(10500);
    expect(Number((await admin("select committed_cost from budget_lines where id = $1", [line]))[0].committed_cost)).toBe(10500);
    await expect(as(sub, "select answer_sub_change($1, true, 'Pat Framer')", [id])).rejects.toThrow(/already answered/);
    // The signed page still shows the price that was signed.
    expect(Number((await page(sub)).doc.amount)).toBe(10000);

    const no = await ask("Back charge", -300);
    await expect(as(sub, "select answer_sub_change($1, false, null, ' ')", [no])).rejects.toThrow(/Say why/);
    await as(sub, "select answer_sub_change($1, false, null, 'Not ours')", [no]);
    const back = await ask("Credit", -200);
    await as(staff, "select close_sub_change($1)", [back]);
    expect(await amountOf()).toBe(10500);
    const text = await ask("Agreed by text", 100);
    await expect(as(sub, "select close_sub_change($1, 'Pat')", [text])).rejects.toThrow(/not found/);
    await as(staff, "select close_sub_change($1, 'Pat Framer')", [text]);
    expect(await amountOf()).toBe(10600);
    await expect(ask("Too much", -20000)).rejects.toThrow(/more than the whole contract/);
  });

  it("asks the sub before a change order from the job or its client moves their signed contract", async () => {
    const start = await amountOf();
    const budget = async () => (await admin<{ b: number; c: number }>("select budgeted_cost::float8 as b, committed_cost::float8 as c from budget_lines where id = $1", [line]))[0];
    const was = await budget();
    const co = async (title: string, price: number, status = "draft") =>
      (await as<{ id: string }>(staff, "insert into change_orders (project_id, title, price_change, cost_change, sub_change, subcontract_id, budget_line_id, status, sent_at) values ($1, $2, $3, 400, 400, $4, $5, $6::text::co_status, case when $6::text = 'sent' then now() end) returning id", [job, title, price, contract, line, status]))[0].id;
    const partOf = async (id: string) => (await admin<{ id: string; status: string }>("select id, status from change_orders where from_change_order_id = $1 order by number desc limit 1", [id]))[0];

    // The client says yes: their part counts, the sub's part waits.
    const sent = await co("Add a window", 600, "sent");
    await as(client, "select client_approve_change_order($1, 'Jane Client', '1.1.1.1', 'phone')", [sent]);
    expect(await amountOf()).toBe(start);
    expect(await budget()).toEqual({ b: was.b + 400, c: was.c });
    expect((await as<{ title: string }>(client, "select title from client_change_orders()")).filter((c) => c.title === "Add a window")).toHaveLength(1);
    const part = await partOf(sent);
    // They say no, and agree at a new price. The budget moves by the difference only.
    await as(sub, "select answer_sub_change($1, false, null, 'Too low')", [part.id]);
    await expect(as(sub, "select ask_sub_again($1, 450)", [part.id])).rejects.toThrow(/not found/);
    await as(staff, "select ask_sub_again($1, 450)", [part.id]);
    await expect(as(staff, "select ask_sub_again($1, 450)", [part.id])).rejects.toThrow(/already asked again/);
    await as(sub, "select answer_sub_change($1, true, 'Pat Framer')", [(await partOf(sent)).id]);
    expect(await amountOf()).toBe(start + 450);
    expect(await budget()).toEqual({ b: was.b + 450, c: was.c + 450 });

    // No client price: the whole change waits for the sub, and the client never sees it.
    const inHouse = await co("Move a wall", 0);
    await as(staff, "select approve_change_order($1, 'Sam')", [inHouse]);
    expect(await budget()).toEqual({ b: was.b + 450, c: was.c + 450 });
    expect((await as<{ title: string }>(client, "select title from client_change_orders()")).some((c) => c.title === "Move a wall")).toBe(false);
    await as(sub, "select answer_sub_change($1, true, 'Pat Framer')", [inHouse]);
    expect(await amountOf()).toBe(start + 850);
    expect(await budget()).toEqual({ b: was.b + 850, c: was.c + 850 });
  });

  it("saves a paper signature as paper, and keeps its scan for the sub", async () => {
    const c = await newContract(job, 700);
    await as(staff, "update subcontracts set signed_at = now(), signed_name = 'Pat', signed_how = 'portal', signed_ip = '9.9.9.9' where id = $1", [c]);
    expect((await admin("select signed_how, signed_ip, signed_doc ->> 'title' as t from subcontracts where id = $1", [c]))[0]).toEqual({ signed_how: "paper", signed_ip: null, t: "Framing" });
    const [d] = await as<{ id: string }>(staff, "insert into documents (project_id, subcontract_id, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'scan.pdf', 'application/pdf', 5, 'x/scan.pdf') returning id", [job, c]);
    expect(await as(sub, "select id from documents where id = $1", [d.id])).toHaveLength(1);
    expect(await as(otherSub, "select id from documents where id = $1", [d.id])).toHaveLength(0);
    await expect(as(staff, "delete from documents where id = $1", [d.id])).rejects.toThrow(/file stays/);
  });

  it("won't delete a job with signed papers, but still deletes one without", async () => {
    expect((await as<{ p: string }>(staff, "select job_signed_papers($1) as p", [job]))[0].p).toBe("2 contracts, 5 change orders");
    expect((await as<{ p: string | null }>(sub, "select job_signed_papers($1) as p", [job]))[0].p).toBeNull();
    await expect(as(staff, "delete from projects where id = $1", [job])).rejects.toThrow(/signed papers \(2 contracts, 5 change orders\)/);
    const plain = await newJob("Mistake");
    await newContract(plain);
    await as(staff, "delete from projects where id = $1", [plain]);
    expect(await admin("select id from projects where id = $1", [plain])).toHaveLength(0);
  });

  it("lets a job go when its only signed papers are the owner's test sub's", async () => {
    const t = await newJob("Test login job");
    const c = await newContract(t);
    await as(sub, "select sign_subcontract($1, 'Pat')", [c]);
    await expect(as(staff, "delete from projects where id = $1", [t])).rejects.toThrow(/1 contract\)/);
    await admin("insert into test_logins (kind, user_id, record_id, added_by) values ('sub', $1, $2, $3)", [sub, subId, staff]);
    await as(staff, "delete from projects where id = $1", [t]);
    expect(await admin("select id from subcontracts where id = $1", [c])).toHaveLength(0);
    await admin("delete from test_logins");
  });

  it("uses the job's own signing company, never the other company's registration number", async () => {
    const j = await newJob("Other company job");
    const c = await newContract(j);
    await admin("update projects set signing_company = 'Second Test LLC' where id = $1", [j]);
    expect((await page(staff, c)).doc.company).toMatchObject({ name: "Second Test LLC", license_no: null });
    await admin("update projects set signing_company_license = 'REG-2' where id = $1", [j]);
    expect((await page(staff, c)).doc.company.license_no).toBe("REG-2");
  });

  it("freezes the owner contract with its allowances and keeps it", async () => {
    const j = await newJob("Client house");
    await admin("insert into selections (project_id, category, item, allowance) values ($1, 'Floors', 'Flooring', 8000)", [j]);
    const [{ id }] = await as<{ id: string }>(staff, "insert into owner_contracts (project_id, amount, scope_of_work, company_signed_name, company_signed_title, company_signed_at) values ($1, 500000, 'Build it', 'Sam Staff', 'Manager', now()) returning id", [j]);
    expect(await page(client, id, "owner_contract_doc")).toBeNull(); // a draft
    await as(staff, "update owner_contracts set sent_at = now() where id = $1", [id]);
    const old = await page(client, id, "owner_contract_doc");
    await as(staff, "update owner_contracts set scope_of_work = 'Build it well' where id = $1", [id]);
    expect((await admin("select company_signed_at from owner_contracts where id = $1", [id]))[0].company_signed_at).toBeNull();
    await expect(as(client, "select sign_owner_contract($1, 'Jane', null, null, null, $2)", [id, old.seen])).rejects.toThrow(/changed while/);
    const now = await page(client, id, "owner_contract_doc");
    await as(client, "select sign_owner_contract($1, 'Jane Client', '1.1.1.1', 'pc', null, $2)", [id, now.seen]);
    await admin("update clients set name = 'Jane Renamed'");
    expect(await page(client, id, "owner_contract_doc")).toEqual(now);
    // Our late signature is allowed once; nothing else is.
    await as(staff, "update owner_contracts set company_signed_name = 'Sam Staff', company_signed_title = 'Manager', company_signed_at = now() where id = $1", [id]);
    await expect(as(staff, "update owner_contracts set company_signed_name = 'X' where id = $1", [id])).rejects.toThrow(/locked/);
    await expect(as(staff, "update owner_contracts set signed_name = 'X' where id = $1", [id])).rejects.toThrow(/locked/);
    await expect(as(staff, "delete from owner_contracts where id = $1", [id])).rejects.toThrow(/can't be deleted/);
    await expect(as(staff, "delete from projects where id = $1", [j])).rejects.toThrow(/signed papers/);
    const [row] = await admin("select * from owner_contracts where id = $1", [id]);
    const pdf = ownerContractPdf({ ...signaturesOf(row), id, project_id: j, doc: now.doc as never, seen: now.seen }).toString("latin1");
    for (const t of ["Build it well", "Flooring: $8,000.00", "Jane Client", "$500,000.00"]) expect(pdf).toContain(t);
    expect(pdf).not.toContain("1.1.1.1");
  });

  it("prints the signed subcontract with both names and no device details", async () => {
    const [row] = await admin("select * from subcontracts where id = $1", [contract]);
    const p = await page(sub);
    const pdf = subcontractPdf({ ...signaturesOf(row), id: contract, project_id: job, sub_id: subId, amount: 0, budget_line_id: null, scope_id: null, sign_required: true, doc: p.doc as never, seen: p.seen }).toString("latin1");
    for (const t of ["Pat Framing", "Frame it and sheathe it", "Pat Framer, Owner", "Sam Staff, Manager", "Test Builder LLC"]) expect(pdf).toContain(t);
    expect(pdf).not.toContain("1.2.3.4");
  });

  it("takes a sub's legal name and registration once, or that they don't need one", async () => {
    await as(sub, "select sub_set_registration('Pat Framing LLC', null, true)");
    expect((await admin("select legal_name, license_no, license_not_needed from subs where id = $1", [subId]))[0]).toEqual({ legal_name: "Pat Framing LLC", license_no: null, license_not_needed: true });
    await as(sub, "select sub_set_registration('Pat Framing LLC', '12345', false)");
    expect((await admin("select license_no, license_not_needed from subs where id = $1", [subId]))[0]).toEqual({ license_no: "12345", license_not_needed: false });
    await expect(as(client, "select sub_set_registration('X', '1', false)")).rejects.toThrow(/not found/);
  });
});
