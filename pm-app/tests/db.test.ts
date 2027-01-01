// Database rules: logins and roles, row-level security, signing and the budget.
// Runs in every `npm test` on a built-in Postgres (PGlite, the same database the
// app uses on Railway) with the migrations and seed applied. scripts/test-db.sh
// sets TEST_DATABASE_URL to run the same tests on a full Postgres server instead.
import fs from "fs";
import path from "path";
import { Client } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { estimateTotals } from "@/lib/estimate-math";

const url = process.env.TEST_DATABASE_URL;
const d = describe;

type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>; end(): Promise<void> };
let db: Db;

/** A fresh in-memory database: the Supabase auth stand-in, every migration, then the seed. */
async function builtInDb(): Promise<Db> {
  const dir = path.join(__dirname, "..", "supabase");
  const pg = new PGlite({ extensions: { pgcrypto } });
  const migrations = fs.readdirSync(path.join(dir, "migrations")).filter((f) => f.endsWith(".sql")).sort();
  const files = [path.join(dir, "tests", "auth_stub.sql"), ...migrations.map((f) => path.join(dir, "migrations", f)), path.join(dir, "seed.sql")];
  for (const f of files) await pg.exec(fs.readFileSync(f, "utf8"));
  return { query: (sql, params) => pg.query(sql, params), end: () => pg.close() };
}

async function admin<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

/** Run SQL as a signed-in app user, the way Supabase's API does. */
async function as<T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    const res = await db.query(sql, params);
    await db.query("commit");
    return res.rows as T[];
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

const jobIdPlaceholder = () => "00000000-0000-0000-0000-000000000000";

async function signUp(email: string): Promise<string> {
  const [row] = await admin<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]);
  return row.id;
}

d("database rules", () => {
  let owner: string, crew: string, stranger: string, clientUser: string, otherClientUser: string;
  let clientId: string, otherClientId: string, projectId: string, estimateId: string;
  let optLineId: string;

  beforeAll(async () => {
    if (url) {
      const c = new Client({ connectionString: url });
      await c.connect();
      db = c;
    } else {
      db = await builtInDb();
    }
  }, 120000);
  afterAll(async () => {
    await db?.end();
  });

  it("makes the first login the owner and holds unknown people as pending", async () => {
    owner = await signUp("owner@example.com");
    crew = await signUp("crew@example.com");
    stranger = await signUp("stranger@example.com");
    const roles = await admin<{ email: string; role: string }>("select email, role from profiles order by created_at");
    expect(roles.map((r) => r.role)).toEqual(["owner", "pending", "pending"]);

    await as(owner, "update profiles set role = 'crew' where id = $1", [crew]);
    const [c] = await admin<{ role: string }>("select role from profiles where id = $1", [crew]);
    expect(c.role).toBe("crew");
  });

  it("blocks anyone but the owner from changing roles", async () => {
    await expect(as(crew, "update profiles set role = 'owner' where id = $1", [crew])).rejects.toThrow(/owner/);
    await expect(as(stranger, "update profiles set role = 'crew' where id = $1", [stranger])).rejects.toThrow(/owner/);
    // People may still change their own name.
    await as(stranger, "update profiles set full_name = 'Stan' where id = $1", [stranger]);
  });

  it("gives an invited person their role on first sign-in, and only the owner can invite", async () => {
    await as(owner, "insert into staff_invites (email, role, invited_by) values ('partner@example.com', 'owner', $1)", [owner]);
    await as(owner, "insert into staff_invites (email, role) values ('helper@example.com', 'crew')");
    await expect(as(crew, "insert into staff_invites (email, role) values ('x@example.com', 'owner')")).rejects.toThrow();
    await expect(as(owner, "insert into staff_invites (email, role) values ('c@example.com', 'client')")).rejects.toThrow();
    expect(await as(crew, "select * from staff_invites")).toEqual([]);

    const partner = await signUp("Partner@Example.com");
    const helper = await signUp("helper@example.com");
    const [p] = await admin<{ role: string }>("select role from profiles where id = $1", [partner]);
    const [h] = await admin<{ role: string }>("select role from profiles where id = $1", [helper]);
    expect(p.role).toBe("owner");
    expect(h.role).toBe("crew");
    const left = await admin("select email from staff_invites where accepted_at is null");
    expect(left).toEqual([]);
    // Back to the way the rest of the tests expect.
    await admin("delete from profiles where id = any($1)", [[partner, helper]]);
    await admin("delete from auth.users where id = any($1)", [[partner, helper]]);
  });

  it("links a client login by email, whether the client record or the login comes first", async () => {
    const [c1] = await as<{ id: string }>(
      crew,
      "insert into clients (name, email) values ('Jane Smith', 'Jane@Example.com') returning id",
    );
    clientId = c1.id;
    clientUser = await signUp("jane@example.com");
    const [p1] = await admin<{ role: string; client_id: string }>("select role, client_id from profiles where id = $1", [clientUser]);
    expect(p1).toEqual({ role: "client", client_id: clientId });

    otherClientUser = await signUp("bob@example.com");
    const [c2] = await as<{ id: string }>(
      crew,
      "insert into clients (name, email) values ('Bob Jones', 'bob@example.com') returning id",
    );
    otherClientId = c2.id;
    const [p2] = await admin<{ role: string; client_id: string }>("select role, client_id from profiles where id = $1", [otherClientUser]);
    expect(p2).toEqual({ role: "client", client_id: otherClientId });
  });

  it("lets staff build a project and an estimate from the price list", async () => {
    const [p] = await as<{ id: string }>(
      crew,
      "insert into projects (name, client_id, tax_rate) values ('Smith bath', $1, 0.05) returning id",
      [clientId],
    );
    projectId = p.id;
    await as(crew, "insert into projects (name, client_id) values ('Jones deck', $1)", [otherClientId]);

    const [e] = await as<{ id: string; version: number }>(
      crew,
      "insert into estimates (project_id, title) values ($1, 'Bathroom remodel') returning id, version",
      [projectId],
    );
    estimateId = e.id;
    expect(e.version).toBe(1);
    const [e2] = await as<{ version: number }>(crew, "insert into estimates (project_id) values ($1) returning version", [projectId]);
    expect(e2.version).toBe(2);

    await as(
      crew,
      `insert into estimate_lines (estimate_id, sort, catalog_item_id, cost_code_id, cost_type_id, name, quantity, unit, unit_cost, markup_pct, taxable)
       select $1, row_number() over (order by name), id, cost_code_id, cost_type_id, name, 3, unit, unit_cost, markup_pct, true
       from catalog_items where name in ('Drywall, 1/2 in, 4x8', 'Carpenter')`,
      [estimateId],
    );
    const [opt] = await as<{ id: string }>(
      crew,
      `insert into estimate_lines (estimate_id, sort, name, quantity, unit, unit_cost, markup_pct, is_optional, is_selected)
       values ($1, 10, 'Heated floor', 1, 'ea', 800, 25, true, false) returning id`,
      [estimateId],
    );
    optLineId = opt.id;
    await as(
      crew,
      `insert into estimate_lines (estimate_id, sort, name, quantity, unit, unit_cost, markup_pct, is_allowance)
       values ($1, 11, 'Tile allowance', 60, 'sf', 8, 0, true)`,
      [estimateId],
    );
  });

  it("computes the same totals in SQL as in the app", async () => {
    const lines = await as<Record<string, string | boolean>>(crew, "select * from estimate_lines where estimate_id = $1", [estimateId]);
    const js = estimateTotals(
      lines.map((l) => ({
        quantity: Number(l.quantity),
        unit_cost: Number(l.unit_cost),
        markup_pct: Number(l.markup_pct),
        taxable: l.taxable as boolean,
        is_optional: l.is_optional as boolean,
        is_selected: l.is_selected as boolean,
      })),
      0.05,
    );
    const [sql] = await as<Record<string, string>>(crew, "select * from estimate_totals($1)", [estimateId]);
    expect(Number(sql.cost)).toBe(js.cost);
    expect(Number(sql.subtotal)).toBe(js.subtotal);
    expect(Number(sql.tax)).toBe(js.tax);
    expect(Number(sql.total)).toBe(js.total);
  });

  it("keeps drafts, costs and the price list away from clients", async () => {
    expect(await as(clientUser, "select id from estimates")).toHaveLength(0);
    await expect(as(clientUser, "select get_client_estimate($1)", [estimateId])).rejects.toThrow(/not found/);
    expect(await as(clientUser, "select id from estimate_lines")).toHaveLength(0);
    expect(await as(clientUser, "select id from catalog_items")).toHaveLength(0);
    expect(await as(clientUser, "select id from budget_lines")).toHaveLength(0);
    expect(await as(clientUser, "select * from estimate_totals($1)", [estimateId])).toEqual([
      { cost: "0.00", subtotal: "0.00", tax: "0.00", total: "0.00" },
    ]);
    const projects = await as<{ name: string }>(clientUser, "select name from projects");
    expect(projects.map((p) => p.name)).toEqual(["Smith bath"]);
    expect(await as(stranger, "select id from projects")).toHaveLength(0);
    expect(await as(stranger, "select id from clients")).toHaveLength(0);
  });

  it("shows a sent estimate to its client with prices only, and marks it viewed", async () => {
    await as(crew, "update estimates set status = 'sent', sent_at = now() where id = $1", [estimateId]);
    const [{ get_client_estimate: est }] = await as<{ get_client_estimate: Record<string, unknown> }>(
      clientUser,
      "select get_client_estimate($1)",
      [estimateId],
    );
    expect(est.status).toBe("viewed");
    const json = JSON.stringify(est);
    expect(json).not.toContain("unit_cost");
    expect(json).not.toContain("markup");
    expect((est.lines as unknown[]).length).toBe(4);
    const [after] = await admin<{ status: string }>("select status from estimates where id = $1", [estimateId]);
    expect(after.status).toBe("viewed");

    await expect(as(otherClientUser, "select get_client_estimate($1)", [estimateId])).rejects.toThrow(/not found/);
    await expect(as(stranger, "select get_client_estimate($1)", [estimateId])).rejects.toThrow(/not found/);
  });

  it("does not let other people sign", async () => {
    await expect(
      as(otherClientUser, "select sign_estimate($1, 'Bob', '{}', null, null)", [estimateId]),
    ).rejects.toThrow(/not found/);
    await expect(as(stranger, "select sign_estimate($1, 'Stan', '{}', null, null)", [estimateId])).rejects.toThrow(
      /not found/,
    );
    await expect(as(clientUser, "select sign_estimate($1, '  ', '{}', null, null)", [estimateId])).rejects.toThrow(
      /full name/,
    );
    // A client cannot just write the status either.
    await as(clientUser, "update estimates set status = 'signed' where id = $1", [estimateId]);
    const [still] = await admin<{ status: string }>("select status from estimates where id = $1", [estimateId]);
    expect(still.status).toBe("viewed");
  });

  it("signing sets the contract price and budget, and locks the estimate", async () => {
    const [{ sign_estimate: res }] = await as<{ sign_estimate: { total: number } }>(
      clientUser,
      "select sign_estimate($1, 'Jane Smith', $2::uuid[], '203.0.113.7', 'test-agent')",
      [estimateId, [optLineId]],
    );
    const [totals] = await as<Record<string, string>>(crew, "select * from estimate_totals($1)", [estimateId]);
    expect(Number(res.total)).toBe(Number(totals.total));

    const [proj] = await admin<{ contract_price: string; status: string; signed_estimate_id: string }>(
      "select contract_price, status, signed_estimate_id from projects where id = $1",
      [projectId],
    );
    expect(Number(proj.contract_price)).toBe(Number(totals.total));
    expect(proj.status).toBe("signed");
    expect(proj.signed_estimate_id).toBe(estimateId);

    const budget = await as<{ name: string; budgeted_cost: string; price: string; is_allowance: boolean }>(
      crew,
      "select name, budgeted_cost, price, is_allowance from budget_lines where project_id = $1 order by name",
      [projectId],
    );
    expect(budget.map((b) => b.name)).toEqual(["Carpenter", "Drywall, 1/2 in, 4x8", "Heated floor", "Tile allowance"]);
    const budgetPrice = budget.reduce((s, b) => s + Number(b.price), 0);
    expect(Math.round(budgetPrice * 100) / 100).toBe(Number(totals.subtotal));
    expect(budget.find((b) => b.name === "Tile allowance")?.is_allowance).toBe(true);

    const [sig] = await admin<{ signer_name: string; ip: string; signer_email: string; signed_in_person: boolean }>(
      "select signer_name, ip, signer_email, signed_in_person from estimate_signatures where estimate_id = $1",
      [estimateId],
    );
    expect(sig).toEqual({ signer_name: "Jane Smith", ip: "203.0.113.7", signer_email: "jane@example.com", signed_in_person: false });

    // Locked, even for staff.
    await expect(as(crew, "update estimates set title = 'x' where id = $1", [estimateId])).rejects.toThrow(/locked/);
    await expect(as(crew, "update estimate_lines set unit_cost = 1 where estimate_id = $1", [estimateId])).rejects.toThrow(/locked/);
    await expect(
      as(crew, "insert into estimate_lines (estimate_id, name) values ($1, 'sneaky')", [estimateId]),
    ).rejects.toThrow(/locked/);
    await expect(as(owner, "delete from estimates where id = $1", [estimateId])).rejects.toThrow(/locked/);
    // Deleting the whole job (owner override) is allowed; see the test further down.
    await expect(as(clientUser, "select sign_estimate($1, 'Jane', '{}', null, null)", [estimateId])).rejects.toThrow(
      /Only a sent estimate/,
    );
  });

  it("refuses a second signed estimate on the same job", async () => {
    const [v2] = await as<{ id: string }>(crew, "select id from estimates where project_id = $1 and version = 2", [projectId]);
    await as(crew, "insert into estimate_lines (estimate_id, name, unit_cost) values ($1, 'Extra', 10)", [v2.id]);
    await as(crew, "update estimates set status = 'sent' where id = $1", [v2.id]);
    await expect(as(clientUser, "select sign_estimate($1, 'Jane', '{}', null, null)", [v2.id])).rejects.toThrow(
      /already has a signed estimate/,
    );
  });

  it("lets staff record an in-person signature and a client decline", async () => {
    const [p] = await as<{ id: string }>(crew, "select id from projects where name = 'Jones deck'");
    const [e] = await as<{ id: string }>(crew, "insert into estimates (project_id, status) values ($1, 'sent') returning id", [p.id]);
    await as(crew, "insert into estimate_lines (estimate_id, name, unit_cost, markup_pct) values ($1, 'Deck', 1000, 10)", [e.id]);
    await as(owner, "select sign_estimate($1, 'Bob Jones', '{}', null, null)", [e.id]);
    const [sig] = await admin<{ signed_in_person: boolean; total: string }>(
      "select signed_in_person, total from estimate_signatures where estimate_id = $1",
      [e.id],
    );
    expect(sig).toEqual({ signed_in_person: true, total: "1100.00" });

    const [p3] = await as<{ id: string }>(crew, "insert into projects (name, client_id) values ('Jones shed', $1) returning id", [
      otherClientId,
    ]);
    const [e3] = await as<{ id: string }>(crew, "insert into estimates (project_id, status) values ($1, 'sent') returning id", [p3.id]);
    await as(otherClientUser, "select decline_estimate($1, 'Too much')", [e3.id]);
    const [d3] = await admin<{ status: string; decline_reason: string }>(
      "select status, decline_reason from estimates where id = $1",
      [e3.id],
    );
    expect(d3).toEqual({ status: "declined", decline_reason: "Too much" });
  });

  it("only the owner edits company settings", async () => {
    await as(crew, "update company_settings set name = 'Crew Co'");
    expect((await admin<{ name: string }>("select name from company_settings"))[0].name).toBe("Your Company");
    await as(owner, "update company_settings set name = 'Fuller Construction'");
    expect((await admin<{ name: string }>("select name from company_settings"))[0].name).toBe("Fuller Construction");
    expect((await as<{ name: string }>(clientUser, "select name from company_settings"))[0].name).toBe("Fuller Construction");
  });

  it("keeps budgets, costs and draws to staff", async () => {
    const [p] = await as<{ id: string }>(crew, "insert into projects (name, square_feet) values ('In-house fourplex', 4000) returning id");
    const [line] = await as<{ id: string }>(
      crew,
      "insert into budget_lines (project_id, name, category, budgeted_cost, price, source) values ($1, 'Framing', 'Framing', 50000, 50000, 'manual') returning id",
      [p.id],
    );
    await as(crew, "insert into cost_entries (project_id, budget_line_id, amount, vendor) values ($1, $2, 1200, 'Spenard Builders')", [p.id, line.id]);
    expect(await as(clientUser, "select id from cost_entries")).toHaveLength(0);
    expect(await as(stranger, "select id from draws")).toHaveLength(0);
    await expect(as(clientUser, "insert into cost_entries (project_id, amount) values ($1, 5)", [p.id])).rejects.toThrow(/row-level security/);
    expect(await as(crew, "select id from cost_entries where project_id = $1", [p.id])).toHaveLength(1);

    // Cost types: staff move a cost to Not job cost; nobody else can; only known types.
    await as(crew, "update cost_entries set cost_type = 'not_job_cost' where project_id = $1", [p.id]);
    expect(await as(clientUser, "update cost_entries set cost_type = null where project_id = $1 returning id", [p.id])).toHaveLength(0);
    expect(await as(stranger, "update cost_entries set cost_type = null where project_id = $1 returning id", [p.id])).toHaveLength(0);
    const [{ cost_type }] = await admin<{ cost_type: string }>("select cost_type from cost_entries where project_id = $1", [p.id]);
    expect(cost_type).toBe("not_job_cost");
    await expect(as(crew, "update cost_entries set cost_type = 'rental' where project_id = $1", [p.id])).rejects.toThrow(/check/);
    const [t] = await as<{ spent: string }>(crew, "select spent from project_totals where project_id = $1", [p.id]);
    expect(Number(t.spent)).toBe(0);
    await as(crew, "update cost_entries set cost_type = null where project_id = $1", [p.id]);
  });

  it("numbers draws per job and freezes amounts once submitted", async () => {
    const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('Draw job') returning id");
    const [line] = await as<{ id: string }>(
      crew,
      "insert into budget_lines (project_id, name, budgeted_cost, price, source) values ($1, 'Site', 10000, 10000, 'manual') returning id",
      [p.id],
    );
    const [d1] = await as<{ id: string; number: number }>(crew, "insert into draws (project_id) values ($1) returning id, number", [p.id]);
    const [d2] = await as<{ number: number }>(crew, "insert into draws (project_id) values ($1) returning number", [p.id]);
    expect([d1.number, d2.number]).toEqual([1, 2]);
    await as(crew, "insert into draw_lines (draw_id, budget_line_id, amount) values ($1, $2, 2500)", [d1.id, line.id]);
    await as(crew, "update draws set status = 'submitted' where id = $1", [d1.id]);
    await expect(as(crew, "update draw_lines set amount = 3000 where draw_id = $1", [d1.id])).rejects.toThrow(/submitted/);
    await as(crew, "update draws set status = 'draft' where id = $1", [d1.id]);
    await as(crew, "update draw_lines set amount = 3000 where draw_id = $1", [d1.id]);
    const [dl] = await admin<{ amount: string }>("select amount from draw_lines where draw_id = $1", [d1.id]);
    expect(dl.amount).toBe("3000.00");
  });

  it("approves an in-house estimate as the budget with no client", async () => {
    const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('Spec house') returning id");
    const [e] = await as<{ id: string }>(crew, "insert into estimates (project_id) values ($1) returning id", [p.id]);
    await as(crew, "insert into estimate_lines (estimate_id, name, unit_cost, markup_pct) values ($1, 'Foundation', 20000, 0)", [e.id]);
    await expect(as(clientUser, "select approve_estimate_internal($1)", [e.id])).rejects.toThrow(/not found/);
    await as(crew, "select approve_estimate_internal($1)", [e.id]);
    const [proj] = await admin<{ contract_price: string }>("select contract_price from projects where id = $1", [p.id]);
    expect(proj.contract_price).toBe("20000.00");
    const lines = await admin("select name from budget_lines where project_id = $1", [p.id]);
    expect(lines).toHaveLength(1);
  });

  it("keeps a signed estimate locked, but lets the whole job be deleted with it", async () => {
    const [p] = await as<{ id: string }>(owner, "insert into projects (name) values ('Test job') returning id");
    const [e] = await as<{ id: string }>(owner, "insert into estimates (project_id) values ($1) returning id", [p.id]);
    await as(owner, "insert into estimate_lines (estimate_id, name, unit_cost, markup_pct) values ($1, 'Framing', 5000, 0)", [e.id]);
    await as(owner, "select approve_estimate_internal($1)", [e.id]);
    await expect(as(owner, "delete from estimates where id = $1", [e.id])).rejects.toThrow(/signed and locked/);
    await expect(as(owner, "delete from estimate_lines where estimate_id = $1", [e.id])).rejects.toThrow(/signed and locked/);
    await as(owner, "delete from projects where id = $1", [p.id]);
    expect(await admin("select id from projects where id = $1", [p.id])).toHaveLength(0);
    expect(await admin("select id from estimates where id = $1", [e.id])).toHaveLength(0);
  });

  describe("subs", () => {
    // These older checks predate signed contracts and the pay checklist; those have their own tests below.
    beforeAll(async () => {
      await admin("update company_settings set require_signed_contract = false, require_pay_waivers = false");
    });
    let subA: string, subB: string, subUserA: string, subUserB: string, scopeId: string, lineId: string, jobId: string;

    it("links a sub login by email", async () => {
      [{ id: subA }] = await as<{ id: string }>(crew, "insert into subs (name, trade, email) values ('Arctic Plumbing', 'Plumbing', 'a@plumb.com') returning id");
      subUserA = await signUp("A@plumb.com");
      subUserB = await signUp("b@plumb.com");
      [{ id: subB }] = await as<{ id: string }>(crew, "insert into subs (name, email) values ('Bay Plumbing', 'b@plumb.com') returning id");
      const roles = await admin<{ role: string; sub_id: string }>("select role, sub_id from profiles where id in ($1, $2) order by email", [subUserA, subUserB]);
      expect(roles).toEqual([{ role: "sub", sub_id: subA }, { role: "sub", sub_id: subB }]);
      // Paperwork on file, so these subs can bill (the rule itself is tested below).
      await admin("update subs set insurance_expires = current_date + 365, workers_comp_exempt = true, w9_received = true where id in ($1, $2)", [subA, subB]);
      await admin("insert into documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) select id, 'insurance', 'coi.pdf', 'application/pdf', 10, 'subs/' || id || '/coi.pdf' from subs where id in ($1, $2)", [subA, subB]);
    });

    it("shows a sub only scopes they were invited to, without job prices", async () => {
      [{ id: jobId }] = await as<{ id: string }>(crew, "insert into projects (name, address, contract_price) values ('Fourplex 5', '1 Bay Rd', 900000) returning id");
      [{ id: lineId }] = await as<{ id: string }>(crew, "insert into budget_lines (project_id, name, category, budgeted_cost, price, source) values ($1, 'Plumbing', 'Plumbing', 40000, 40000, 'manual') returning id", [jobId]);
      [{ id: scopeId }] = await as<{ id: string }>(crew, "insert into scopes (project_id, budget_line_id, title) values ($1, $2, 'Rough and finish plumbing') returning id", [jobId, lineId]);
      await as(crew, "insert into scope_invites (scope_id, sub_id) values ($1, $2), ($1, $3)", [scopeId, subA, subB]);
      expect(await as(subUserA, "select id from scopes")).toHaveLength(0); // still a draft
      await as(crew, "update scopes set status = 'bidding' where id = $1", [scopeId]);
      expect(await as(subUserA, "select id from scopes")).toHaveLength(1);
      expect(await as(subUserA, "select id from projects")).toHaveLength(0);
      expect(await as(subUserA, "select id from budget_lines")).toHaveLength(0);
      expect(await as(subUserA, "select * from sub_projects()")).toEqual([{ id: jobId, name: "Fourplex 5", address: "1 Bay Rd" }]);
      expect(await as(clientUser, "select id from scopes")).toHaveLength(0);
    });

    it("keeps each sub's bid private and awards one", async () => {
      await as(subUserA, "select submit_bid($1, 38000, 'PEX')", [scopeId]);
      await as(subUserA, "select submit_bid($1, 36500, 'PEX, revised')", [scopeId]);
      await as(subUserB, "select submit_bid($1, 41000)", [scopeId]);
      const mine = await as<{ amount: string }>(subUserA, "select amount from sub_bids");
      expect(mine).toEqual([{ amount: "36500.00" }]);
      await expect(as(subUserA, "insert into sub_bids (scope_id, sub_id, amount) values ($1, $2, 1)", [scopeId, subB])).rejects.toThrow(/row-level security/);
      await expect(as(subUserA, "select award_bid(id) from sub_bids")).rejects.toThrow(/not found/);
      const [bid] = await as<{ id: string }>(crew, "select id from sub_bids where sub_id = $1", [subA]);
      await as(crew, "select award_bid($1)", [bid.id]);
      const statuses = await admin<{ status: string }>("select status from sub_bids where scope_id = $1 order by amount", [scopeId]);
      expect(statuses.map((s) => s.status)).toEqual(["awarded", "not_selected"]);
      const [line] = await admin<{ committed_cost: string }>("select committed_cost from budget_lines where id = $1", [lineId]);
      expect(line.committed_cost).toBe("36500.00");
      await expect(as(subUserB, "select submit_bid($1, 30000)", [scopeId])).rejects.toThrow(/no longer taking bids/);
      expect(await as(subUserB, "select id from subcontracts")).toHaveLength(0);
      // The award is a draft until staff send it: the winner can't see it yet.
      expect(await as(subUserA, "select id from subcontracts")).toHaveLength(0);
      await as(crew, "update subcontracts set sent_at = now() where scope_id = $1", [scopeId]);
      expect(await as(subUserA, "select id from subcontracts")).toHaveLength(1);
    });

    it("lets a sub bill their contract, and approval adds it to job costs", async () => {
      const [c] = await as<{ id: string }>(subUserA, "select id from subcontracts");
      await expect(as(subUserB, "select submit_sub_invoice($1, '1', null, 100, null)", [c.id])).rejects.toThrow(/not found/);
      await expect(as(subUserA, "select submit_sub_invoice($1, '1', null, 40000, null)", [c.id])).rejects.toThrow(/more than what is left/);
      const [{ submit_sub_invoice: invId }] = await as<{ submit_sub_invoice: string }>(subUserA, "select submit_sub_invoice($1, 'INV-1', '2026-12-01', 12000, 'Rough-in')", [c.id]);
      await expect(as(subUserA, "update sub_invoices set status = 'paid'")).resolves.toBeDefined();
      expect((await admin<{ status: string }>("select status from sub_invoices where id = $1", [invId]))[0].status).toBe("submitted");
      await as(crew, "select approve_sub_invoice($1)", [invId]);
      const costs = await admin<{ amount: string; vendor: string; category: string; budget_line_id: string }>(
        "select amount, vendor, category, budget_line_id from cost_entries where source = 'sub_invoice'",
      );
      expect(costs).toEqual([{ amount: "12000.00", vendor: "Arctic Plumbing", category: "Plumbing", budget_line_id: lineId }]);
      await as(crew, "select reject_sub_invoice($1, 'Wrong job')", [invId]);
      expect(await admin("select id from cost_entries where source = 'sub_invoice'")).toHaveLength(0);
      expect(await as(subUserB, "select id from sub_invoices")).toHaveLength(0);
      expect(await as(subUserA, "select status, reject_reason from sub_invoices")).toEqual([{ status: "rejected", reject_reason: "Wrong job" }]);
    });

    it("lets a sub attach a PDF only to their own invoice, and approval files it with the cost", async () => {
      const [c] = await as<{ id: string }>(subUserA, "select id from subcontracts");
      const [{ submit_sub_invoice: inv }] = await as<{ submit_sub_invoice: string }>(subUserA, "select submit_sub_invoice($1, 'INV-2', null, 5000, 'Trim-out')", [c.id]);
      const doc = "insert into documents (project_id, sub_invoice_id, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'inv.pdf', 'application/pdf', 10, $3)";
      await expect(as(subUserB, doc, [jobId, inv, "b/x.pdf"])).rejects.toThrow(/row-level security/);
      await as(subUserA, doc, [jobId, inv, "a/x.pdf"]);
      expect(await as(subUserB, "select id from documents where sub_invoice_id is not null")).toHaveLength(0);
      expect(await as(subUserA, "select file_name from documents where sub_invoice_id is not null")).toEqual([{ file_name: "inv.pdf" }]);
      await as(crew, "select approve_sub_invoice($1)", [inv]);
      const [d] = await admin<{ linked: boolean }>("select cost_entry_id is not null as linked from documents where sub_invoice_id = $1", [inv]);
      expect(d.linked).toBe(true);
    });
  });

  describe("change orders and client invoices", () => {
    let job: string, line: string;

    it("lets a client approve a sent change order, updating contract and budget", async () => {
      [{ id: job }] = await as<{ id: string }>(crew, "insert into projects (name, client_id, contract_price) values ('Smith addition', $1, 100000) returning id", [clientId]);
      [{ id: line }] = await as<{ id: string }>(crew, "insert into budget_lines (project_id, name, category, budgeted_cost, price, source) values ($1, 'Framing', 'Framing', 20000, 25000, 'manual') returning id", [job]);
      const [co] = await as<{ id: string; number: number }>(crew, "insert into change_orders (project_id, title, budget_line_id, cost_change, price_change) values ($1, 'Bigger deck', $2, 4000, 5500) returning id, number", [job, line]);
      expect(co.number).toBe(1);
      expect(await as(clientUser, "select * from client_change_orders()")).toHaveLength(0); // draft
      await expect(as(clientUser, "select approve_change_order($1, 'Jane')", [co.id])).rejects.toThrow(/not found/);
      await as(crew, "update change_orders set status = 'sent' where id = $1", [co.id]);
      const seen = await as<Record<string, unknown>>(clientUser, "select * from client_change_orders()");
      expect(seen).toHaveLength(1);
      expect(seen[0]).not.toHaveProperty("cost_change");
      expect(await as(clientUser, "select id from change_orders")).toHaveLength(0);
      await expect(as(otherClientUser, "select approve_change_order($1, 'Bob')", [co.id])).rejects.toThrow(/not found/);
      await as(clientUser, "select approve_change_order($1, 'Jane Smith')", [co.id]);
      const [p] = await admin<{ contract_price: string }>("select contract_price from projects where id = $1", [job]);
      expect(p.contract_price).toBe("105500.00");
      const [l] = await admin<{ budgeted_cost: string; price: string }>("select budgeted_cost, price from budget_lines where id = $1", [line]);
      expect(l).toEqual({ budgeted_cost: "24000.00", price: "30500.00" });
      await expect(as(crew, "update change_orders set price_change = 1 where id = $1", [co.id])).rejects.toThrow(/can't be changed/);
    });

    it("approves in-house change orders with a new budget line and a sub contract change", async () => {
      const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('Spec fourplex') returning id");
      const [s] = await as<{ id: string }>(crew, "insert into subs (name) values ('Kenai Electric') returning id");
      const [c] = await as<{ id: string }>(crew, "insert into subcontracts (project_id, sub_id, title, amount) values ($1, $2, 'Wiring', 30000) returning id", [p.id, s.id]);
      const [co] = await as<{ id: string }>(crew, "insert into change_orders (project_id, title, new_category, cost_change, subcontract_id, sub_change) values ($1, 'EV chargers', 'EV Chargers', 6000, $2, 6000) returning id", [p.id, c.id]);
      await as(crew, "select approve_change_order($1, 'Riston')", [co.id]);
      const [line] = await admin<{ budgeted_cost: string; committed_cost: string }>("select budgeted_cost, committed_cost from budget_lines where project_id = $1 and name = 'EV Chargers'", [p.id]);
      expect(line).toEqual({ budgeted_cost: "6000.00", committed_cost: "6000.00" });
      const [sc] = await admin<{ amount: string }>("select amount from subcontracts where id = $1", [c.id]);
      expect(sc.amount).toBe("36000.00");
      const [pr] = await admin<{ contract_price: string | null }>("select contract_price from projects where id = $1", [p.id]);
      expect(pr.contract_price).toBeNull();
    });

    it("shows sent invoices to the client, freezes lines, and marks paid when covered", async () => {
      const [inv] = await as<{ id: string; number: number }>(crew, "insert into client_invoices (project_id) values ($1) returning id, number", [job]);
      await as(crew, "insert into client_invoice_lines (invoice_id, description, amount) values ($1, 'Draw 1: 30% of contract', 30000), ($1, 'CO #1', 5500)", [inv.id]);
      expect(await as(clientUser, "select id from client_invoices")).toHaveLength(0);
      await as(crew, "update client_invoices set status = 'sent' where id = $1", [inv.id]);
      expect(await as(clientUser, "select id from client_invoice_lines")).toHaveLength(2);
      expect(await as(otherClientUser, "select id from client_invoices")).toHaveLength(0);
      await expect(as(crew, "update client_invoice_lines set amount = 1 where invoice_id = $1", [inv.id])).rejects.toThrow(/was sent/);
      await as(crew, "insert into client_payments (invoice_id, amount) values ($1, 20000)", [inv.id]);
      expect((await admin<{ status: string }>("select status from client_invoices where id = $1", [inv.id]))[0].status).toBe("sent");
      await as(crew, "insert into client_payments (invoice_id, amount) values ($1, 15500)", [inv.id]);
      expect((await admin<{ status: string }>("select status from client_invoices where id = $1", [inv.id]))[0].status).toBe("paid");
      await expect(as(clientUser, "insert into client_payments (invoice_id, amount) values ($1, 1)", [inv.id])).rejects.toThrow(/row-level security/);
    });
  });

  describe("schedule, logs, punch list, selections", () => {
    it("shows a sub only their own schedule and punch items, and lets them tick them off", async () => {
      const [p] = await as<{ id: string }>(crew, "insert into projects (name, client_id) values ('Punch job', $1) returning id", [clientId]);
      const [s1] = await as<{ id: string }>(crew, "insert into subs (name, email) values ('Painter Pete', 'pete@paint.com') returning id");
      const pete = await signUp("pete@paint.com");
      await as(crew, "insert into schedule_tasks (project_id, name, start_date, end_date, sub_id) values ($1, 'Paint', '2026-12-10', '2026-12-14', $2), ($1, 'Flooring', '2026-12-15', '2026-12-18', null)", [p.id, s1.id]);
      const [t] = await as<{ id: string }>(crew, "insert into todos (project_id, kind, title, assigned_sub_id) values ($1, 'punch', 'Touch up hall', $2) returning id", [p.id, s1.id]);
      await as(crew, "insert into todos (project_id, kind, title) values ($1, 'todo', 'Order trim')", [p.id]);
      expect(await as(pete, "select name from schedule_tasks")).toEqual([{ name: "Paint" }]);
      expect(await as(pete, "select title from todos")).toEqual([{ title: "Touch up hall" }]);
      expect(await as(pete, "select name from sub_projects()")).toEqual([{ name: "Punch job" }]);
      // Building owners never read the task rows themselves, only the copy staff send them.
      expect(await as(clientUser, "select name from schedule_tasks where project_id = $1", [p.id])).toHaveLength(0);
      expect(await as(clientUser, "select id from todos")).toHaveLength(0);
      await as(pete, "select sub_set_todo_done($1, true)", [t.id]);
      const [done] = await admin<{ done_by_name: string }>("select done_by_name from todos where id = $1", [t.id]);
      expect(done.done_by_name).toBe("Painter Pete");
      await expect(as(clientUser, "select sub_set_todo_done($1, true)", [t.id])).rejects.toThrow(/not found/);
      expect(await as(pete, "select id from daily_logs")).toHaveLength(0);
    });

    it("lets the client pick a selection option until it is approved", async () => {
      const [p] = await as<{ id: string }>(crew, "insert into projects (name, client_id) values ('Selections job', $1) returning id", [clientId]);
      const [sel] = await as<{ id: string }>(crew, "insert into selections (project_id, category, item, allowance) values ($1, 'Flooring', 'Living room LVP', 4000) returning id", [p.id]);
      const [o1] = await as<{ id: string }>(crew, "insert into selection_options (selection_id, name, price) values ($1, 'Basic LVP', 3800) returning id", [sel.id]);
      const [o2] = await as<{ id: string }>(crew, "insert into selection_options (selection_id, name, price) values ($1, 'Oak hardwood', 7200) returning id", [sel.id]);
      expect(await as(clientUser, "select name from selection_options order by price")).toEqual([{ name: "Basic LVP" }, { name: "Oak hardwood" }]);
      expect(await as(otherClientUser, "select id from selections")).toHaveLength(0);
      await expect(as(otherClientUser, "select choose_selection($1, $2, null)", [sel.id, o2.id])).rejects.toThrow(/not found/);
      await expect(as(clientUser, "select choose_selection($1, $2, null)", [sel.id, o1.id === o2.id ? null : jobIdPlaceholder()])).rejects.toThrow();
      await as(clientUser, "select choose_selection($1, $2, 'Love it')", [sel.id, o2.id]);
      const [row] = await admin<{ status: string; chosen_option_id: string }>("select status, chosen_option_id from selections where id = $1", [sel.id]);
      expect(row).toEqual({ status: "chosen", chosen_option_id: o2.id });
      await as(crew, "update selections set status = 'approved' where id = $1", [sel.id]);
      await expect(as(clientUser, "select choose_selection($1, $2, null)", [sel.id, o1.id])).rejects.toThrow(/already approved/);
    });
  });

  describe("daily list, paperwork, waivers and retainage", () => {
    it("keeps general to-dos (no job) on the staff list only", async () => {
      await as(crew, "insert into todos (title, planned_for) values ('Call the bank', '2026-12-02')");
      const [t] = await admin<{ created_by: string; project_id: string | null }>("select created_by, project_id from todos where title = 'Call the bank'");
      expect(t).toEqual({ created_by: crew, project_id: null });
      expect(await as(clientUser, "select id from todos where project_id is null")).toHaveLength(0);
    });

    it("lets a sub upload their own insurance and W-9, and nothing else", async () => {
      const [s] = await as<{ id: string }>(crew, "insert into subs (name, email) values ('Kodiak Drywall', 'k@dry.com') returning id");
      const [other] = await as<{ id: string }>(crew, "insert into subs (name) values ('Other Sub') returning id");
      const k = await signUp("k@dry.com");
      const doc = "insert into documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'c.pdf', 'application/pdf', 10, $3)";
      await as(k, doc, [s.id, "insurance", "subs/k/coi.pdf"]);
      await as(k, doc, [s.id, "workers_comp", "subs/k/wc.pdf"]);
      await expect(as(k, doc, [other.id, "workers_comp", "subs/o/wc.pdf"])).rejects.toThrow(/row-level security/);
      await expect(as(k, doc, [other.id, "insurance", "subs/o/coi.pdf"])).rejects.toThrow(/row-level security/);
      await expect(as(k, doc, [s.id, "waiver", "subs/k/w.pdf"])).rejects.toThrow(/row-level security/);
      expect(await as(k, "select doc_kind from documents order by doc_kind")).toEqual([{ doc_kind: "insurance" }, { doc_kind: "workers_comp" }]);
      expect(await as(clientUser, "select id from documents where sub_id is not null")).toHaveLength(0);
      expect(await as(crew, "select id from documents where sub_id = $1", [s.id])).toHaveLength(2);
    });

    it("blocks approval without a lien waiver only when the rule is on", async () => {
      const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('Waiver job') returning id");
      const [s] = await as<{ id: string }>(crew, "insert into subs (name) values ('Tok Roofing') returning id");
      const [c] = await as<{ id: string }>(crew, "insert into subcontracts (project_id, sub_id, title, amount) values ($1, $2, 'Roof', 20000) returning id", [p.id, s.id]);
      const add = (no: string) =>
        as<{ id: string }>(crew, "insert into sub_invoices (subcontract_id, sub_id, project_id, invoice_no, amount) values ($1, $2, $3, $4, 1000) returning id", [c.id, s.id, p.id, no]);
      const [i1] = await add("R-1");
      await as(owner, "update company_settings set require_waiver = true");
      await expect(as(crew, "select approve_sub_invoice($1)", [i1.id])).rejects.toThrow(/no lien waiver/);
      await as(crew, "update sub_invoices set waiver_status = 'conditional' where id = $1", [i1.id]);
      await as(crew, "select approve_sub_invoice($1)", [i1.id]);
      const [i2] = await add("R-2");
      await as(crew, "insert into documents (project_id, sub_invoice_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'waiver', 'w.pdf', 'application/pdf', 10, 'w/r2.pdf')", [p.id, i2.id]);
      await as(crew, "select approve_sub_invoice($1)", [i2.id]);
      const [w] = await admin<{ cost_entry_id: string | null }>("select cost_entry_id from documents where storage_path = 'w/r2.pdf'");
      expect(w.cost_entry_id).toBeNull(); // the waiver isn't the bill
      await as(owner, "update company_settings set require_waiver = false");
    });

    it("holds retainage when turned on, books the full cost, and releases what's held once", async () => {
      const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('Retainage job') returning id");
      const [s] = await as<{ id: string }>(crew, "insert into subs (name) values ('Seward Concrete') returning id");
      const [c] = await as<{ id: string }>(crew, "insert into subcontracts (project_id, sub_id, title, amount, retainage_pct) values ($1, $2, 'Slab', 10000, 10) returning id", [p.id, s.id]);
      const bill = async (amt: number) => {
        const [i] = await as<{ id: string }>(crew, "insert into sub_invoices (subcontract_id, sub_id, project_id, amount) values ($1, $2, $3, $4) returning id", [c.id, s.id, p.id, amt]);
        await as(crew, "select approve_sub_invoice($1)", [i.id]);
        return i.id;
      };
      await bill(2000); // retainage off: nothing held
      await as(owner, "update company_settings set retainage_enabled = true");
      await bill(4000);
      await bill(4000); // the contract is now fully billed
      const held = await admin<{ retainage_held: string }>("select retainage_held from sub_invoices where subcontract_id = $1 order by created_at", [c.id]);
      expect(held.map((h) => h.retainage_held)).toEqual(["0.00", "400.00", "400.00"]);
      const [cost] = await admin<{ total: string }>("select sum(amount) as total from cost_entries where project_id = $1", [p.id]);
      expect(cost.total).toBe("10000.00");
      await expect(as(clientUser, "select release_retainage($1)", [c.id])).rejects.toThrow(/not found/);
      await as(crew, "select release_retainage($1)", [c.id]);
      const [rel] = await admin<{ amount: string; status: string }>("select amount, status from sub_invoices where subcontract_id = $1 and is_retainage_release", [c.id]);
      expect(rel).toEqual({ amount: "800.00", status: "approved" });
      await expect(as(crew, "select release_retainage($1)", [c.id])).rejects.toThrow(/Nothing is held/);
      // The release isn't new billing and adds no cost.
      const [after] = await admin<{ total: string }>("select sum(amount) as total from cost_entries where project_id = $1", [p.id]);
      expect(after.total).toBe("10000.00");
      await as(owner, "update company_settings set retainage_enabled = false");
    });
  });

  describe("sub paperwork before billing", () => {
    it("blocks a sub's invoice until insurance, workers comp and W-9 are in, and lets them fix it themselves", async () => {
      const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('Paperwork job') returning id");
      const [s] = await as<{ id: string }>(crew, "insert into subs (name, email) values ('Nome Siding', 'n@siding.com') returning id");
      const n = await signUp("n@siding.com");
      const [c] = await as<{ id: string }>(crew, "insert into subcontracts (project_id, sub_id, title, amount, sent_at) values ($1, $2, 'Siding', 9000, now()) returning id", [p.id, s.id]);
      const bill = (no = "S-1") => as(n, "select submit_sub_invoice($1, $2, null, 1000, null)", [c.id, no]);
      await expect(bill()).rejects.toThrow(/Liability insurance certificate.*Workers comp.*W-9/);
      // Staff can still enter one for them.
      await as(crew, "select submit_sub_invoice($1, 'S-0', null, 500, null)", [c.id]);
      // The sub fills in their own dates; they can't touch anything else on their record.
      await as(n, "select sub_update_paperwork('2027-06-30', null, true)");
      await expect(as(n, "update subs set name = 'Hacked' where id = $1 returning id", [s.id])).resolves.toHaveLength(0);
      await expect(bill()).rejects.toThrow(/Still needed: W-9\./);
      await as(n, "insert into documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, 'w9', 'w9.pdf', 'application/pdf', 10, 'subs/n/w9.pdf')", [s.id]);
      // A typed date isn't enough: the certificate itself has to be in.
      await expect(bill()).rejects.toThrow(/we have the date, send the file/);
      await as(n, "insert into documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, 'insurance', 'coi.pdf', 'application/pdf', 10, 'subs/n/coi.pdf')", [s.id]);
      await bill();
      // Expired insurance blocks again; turning the rule off lets it through.
      await admin("update subs set insurance_expires = current_date - 1 where id = $1", [s.id]);
      await expect(bill()).rejects.toThrow(/expired/);
      await as(owner, "update company_settings set require_paperwork = false");
      // The same invoice number can't be sent twice, and subs must give one.
      await expect(bill("s-1 ")).rejects.toThrow(/already sent/);
      await expect(bill("")).rejects.toThrow(/invoice number/);
      await bill("S-2");
      await as(owner, "update company_settings set require_paperwork = true");
      expect(await as(clientUser, "select sub_paperwork_missing($1) as m", [s.id])).toEqual([{ m: null }]);
      await expect(as(clientUser, "select sub_update_paperwork(null, null, null)")).rejects.toThrow(/Only a sub/);
    });
  });

  describe("direct deposit (ACH) through QuickBooks", () => {
    it("lets a sub ask for direct deposit, gives the owner a to-do, and never takes bank numbers", async () => {
      const [s] = await as<{ id: string }>(crew, "insert into subs (name, email) values ('Kenai Plumbing', 'k@plumb.com') returning id");
      const k = await signUp("k@plumb.com");
      const sub = async () =>
        (await admin<{ pay_method: string | null; pay_email: string | null; ach_status: string; ach_waiting_item_id: string | null }>(
          "select pay_method, pay_email, ach_status, ach_waiting_item_id from subs where id = $1", [s.id]))[0];
      expect(await sub()).toMatchObject({ pay_method: null, ach_status: "none" });
      await expect(as(k, "select sub_set_pay_method('wire', null)")).rejects.toThrow(/direct deposit or check/);
      await expect(as(k, "select sub_set_pay_method('ach', 'not-an-email')")).rejects.toThrow(/email/);

      await as(k, "select sub_set_pay_method('ach', ' Office@Plumb.com ')");
      const asked = await sub();
      expect(asked).toMatchObject({ pay_method: "ach", pay_email: "office@plumb.com", ach_status: "asked" });
      const [item] = await admin<{ title: string; owner_id: string; contact: string; done_at: string | null }>(
        "select title, owner_id, contact, done_at from waiting_items where id = $1", [asked.ach_waiting_item_id]);
      expect(item).toMatchObject({ title: "Send QuickBooks bank form to Kenai Plumbing", owner_id: owner, contact: "office@plumb.com", done_at: null });
      // Asking again with the same email doesn't pile up to-dos.
      await as(k, "select sub_set_pay_method('ach', 'office@plumb.com')");
      expect((await sub()).ach_waiting_item_id).toBe(asked.ach_waiting_item_id);

      // Owner sends QuickBooks' form: the to-do closes.
      await expect(as(clientUser, "select staff_set_ach_status($1, 'ready')", [s.id])).rejects.toThrow(/not found/);
      await as(owner, "select staff_set_ach_status($1, 'invited')", [s.id]);
      expect((await sub()).ach_status).toBe("invited");
      const [closed] = await admin<{ done_at: string | null }>("select done_at from waiting_items where id = $1", [asked.ach_waiting_item_id]);
      expect(closed.done_at).not.toBeNull();

      // The sub finishes the form; only their own record changes.
      await as(k, "select sub_bank_added()");
      expect((await sub()).ach_status).toBe("ready");
      await expect(as(k, "update subs set ach_status = 'none' where id = $1 returning id", [s.id])).resolves.toHaveLength(0);
      await expect(as(clientUser, "select sub_bank_added()")).rejects.toThrow(/Only a sub/);

      // Back to checks.
      await as(k, "select sub_set_pay_method('check', null)");
      expect(await sub()).toMatchObject({ pay_method: "check" });
      // No column anywhere holds a bank account or routing number.
      const cols = await admin<{ column_name: string }>(
        "select column_name from information_schema.columns where table_schema = 'public' and (column_name ilike '%routing%' or column_name ilike '%account_n%')");
      expect(cols).toEqual([]);
    });
  });

  describe("schedule progress and dependencies", () => {
    let job: string;
    const ins = async (name: string, start: string, end: string, after: string | null = null) =>
      (await as<{ id: string }>(crew, "insert into schedule_tasks (project_id, name, start_date, end_date, after_task_id) values ($1, $2, $3, $4, $5) returning id", [job, name, start, end, after]))[0].id;
    const get = async (id: string) =>
      (await admin<{ start_date: string; end_date: string; status: string; percent_complete: number }>(
        "select to_char(start_date, 'YYYY-MM-DD') as start_date, to_char(end_date, 'YYYY-MM-DD') as end_date, status, percent_complete from schedule_tasks where id = $1", [id]))[0];

    it("keeps % done and status in step", async () => {
      [{ id: job }] = await as<{ id: string }>(crew, "insert into projects (name) values ('Schedule job') returning id");
      const t = await ins("Framing", "2027-01-04", "2027-01-15");
      await as(crew, "update schedule_tasks set percent_complete = 40 where id = $1", [t]);
      expect(await get(t)).toMatchObject({ status: "in_progress", percent_complete: 40 });
      await as(crew, "update schedule_tasks set percent_complete = 100 where id = $1", [t]);
      expect(await get(t)).toMatchObject({ status: "done", percent_complete: 100 });
      await as(crew, "update schedule_tasks set status = 'in_progress' where id = $1", [t]);
      expect(await get(t)).toMatchObject({ status: "in_progress", percent_complete: 50 });
      await as(crew, "update schedule_tasks set status = 'not_started' where id = $1", [t]);
      expect((await get(t)).percent_complete).toBe(0);
    });

    it("moves only the tasks waiting on a late task, down the chain", async () => {
      const a = await ins("Foundation", "2027-02-01", "2027-02-05");
      const b = await ins("Framing", "2027-02-01", "2027-02-10", a); // can't start until a is done
      expect(await get(b)).toMatchObject({ start_date: "2027-02-06", end_date: "2027-02-15" });
      const c = await ins("Roofing", "2027-02-16", "2027-02-18", b);
      const other = await ins("Order windows", "2027-02-02", "2027-02-03");
      await as(crew, "update schedule_tasks set end_date = '2027-02-08' where id = $1", [a]); // 3 days late
      expect(await get(b)).toMatchObject({ start_date: "2027-02-09", end_date: "2027-02-18" });
      expect(await get(c)).toMatchObject({ start_date: "2027-02-19", end_date: "2027-02-21" });
      expect(await get(other)).toMatchObject({ start_date: "2027-02-02", end_date: "2027-02-03" });
      // Finishing early doesn't pull the others in.
      await as(crew, "update schedule_tasks set end_date = '2027-02-04' where id = $1", [a]);
      expect((await get(b)).start_date).toBe("2027-02-09");
      // No loops, and no waiting on another job's task.
      await expect(as(crew, "update schedule_tasks set after_task_id = $1 where id = $2", [c, a])).rejects.toThrow(/loop/);
      const [p2] = await as<{ id: string }>(crew, "insert into projects (name) values ('Other job') returning id");
      await expect(as(crew, "insert into schedule_tasks (project_id, name, start_date, end_date, after_task_id) values ($1, 'X', '2027-03-01', '2027-03-02', $2)", [p2.id, a])).rejects.toThrow(/same job/);
    });

    it("holds a task with no dates yet, and dates the tasks waiting on it once it gets them", async () => {
      const [mea] = await as<{ id: string }>(crew,
        "insert into schedule_tasks (project_id, name, waiting_on, planned_days) values ($1, 'MEA electrical install', 'MEA supervisor approval', 3) returning id", [job]);
      const [energize] = await as<{ id: string }>(crew,
        "insert into schedule_tasks (project_id, name, after_task_id, planned_days) values ($1, 'Energize panels', $2, 2) returning id", [job, mea.id]);
      const [trim] = await as<{ id: string }>(crew,
        "insert into schedule_tasks (project_id, name, after_task_id) values ($1, 'Trim out', $2) returning id", [job, energize.id]);
      expect(await get(mea.id)).toMatchObject({ start_date: null, end_date: null, status: "not_started" });
      // One date without the other isn't allowed.
      await expect(as(crew, "update schedule_tasks set start_date = '2027-04-01' where id = $1", [mea.id])).rejects.toThrow(/check/);
      // Approval came in: give it dates. The chain waiting on it gets dated.
      await as(crew, "update schedule_tasks set start_date = '2027-04-05', end_date = '2027-04-07' where id = $1", [mea.id]);
      expect(await get(energize.id)).toMatchObject({ start_date: "2027-04-08", end_date: "2027-04-09" });
      expect(await get(trim.id)).toMatchObject({ start_date: "2027-04-10", end_date: "2027-04-10" });
      // A dated task that waits on an undated one keeps its dates.
      const [hold] = await as<{ id: string }>(crew, "insert into schedule_tasks (project_id, name) values ($1, 'Inspection') returning id", [job]);
      const after = await ins("Insulation", "2027-05-01", "2027-05-03", hold.id);
      expect(await get(after)).toMatchObject({ start_date: "2027-05-01", end_date: "2027-05-03" });
    });

    it("keeps the first plan, logs every date move, and records the real start and finish", async () => {
      const a = await ins("Footings", "2027-06-01", "2027-06-03");
      const b = await ins("Walls", "2027-06-04", "2027-06-08", a);
      const row = async (id: string) => (await admin<Record<string, string | null>>(
        "select to_char(baseline_start, 'YYYY-MM-DD') bs, to_char(baseline_end, 'YYYY-MM-DD') be, to_char(actual_start, 'YYYY-MM-DD') ast, to_char(actual_finish, 'YYYY-MM-DD') af, change_reason from schedule_tasks where id = $1", [id]))[0];
      expect(await row(a)).toMatchObject({ bs: "2027-06-01", be: "2027-06-03", ast: null, af: null });
      await as(crew, "update schedule_tasks set end_date = '2027-06-05', change_reason = 'Rain' where id = $1", [a]);
      expect(await row(a)).toMatchObject({ bs: "2027-06-01", be: "2027-06-03", change_reason: null });
      const log = await as<{ task_name: string; reason: string; old_end: string; new_end: string }>(crew,
        "select task_name, reason, to_char(old_end, 'YYYY-MM-DD') old_end, to_char(new_end, 'YYYY-MM-DD') new_end from schedule_task_changes where task_id in ($1, $2) order by changed_at, task_name", [a, b]);
      expect(log).toEqual(expect.arrayContaining([
        { task_name: "Footings", reason: "Rain", old_end: "2027-06-03", new_end: "2027-06-05" },
        { task_name: "Walls", reason: "Moved because Footings moved", old_end: "2027-06-08", new_end: "2027-06-10" },
      ]));
      expect(log).toHaveLength(2);
      // % done sets the actual start and finish.
      await as(crew, "update schedule_tasks set percent_complete = 50 where id = $1", [a]);
      const started = await row(a);
      expect(started.ast).not.toBeNull();
      await as(crew, "update schedule_tasks set percent_complete = 100 where id = $1", [a]);
      expect((await row(a)).af).not.toBeNull();
      await as(crew, "update schedule_tasks set percent_complete = 90 where id = $1", [a]);
      expect((await row(a)).af).toBeNull();
      // Only staff see the log, and nobody can write it directly.
      expect(await as(clientUser, "select * from schedule_task_changes")).toHaveLength(0);
      await expect(as(crew, "insert into schedule_task_changes (project_id, task_name) values ($1, 'x')", [job])).rejects.toThrow();
    });
  });

  describe("bid packages", () => {
    it("shows invited subs the plans once a package is sent, takes their bid PDF, and builds the budget on award", async () => {
      const [job] = await as<{ id: string }>(crew, "insert into projects (name) values ('Bid job') returning id");
      const [s1] = await as<{ id: string }>(crew, "insert into subs (name, trade, email) values ('Denali Drywall', 'Drywall', 'd@wall.com') returning id");
      const [s2] = await as<{ id: string }>(crew, "insert into subs (name, trade, email) values ('Knik Drywall', 'Drywall', 'k@wall.com') returning id");
      const u1 = await signUp("d@wall.com");
      const u2 = await signUp("k@wall.com");
      const [pkg] = await as<{ id: string }>(crew, "insert into scopes (project_id, title, trade) values ($1, 'Drywall', 'Drywall') returning id", [job.id]);
      const [other] = await as<{ id: string }>(crew, "insert into scopes (project_id, title, trade) values ($1, 'Roofing', 'Roofing') returning id", [job.id]);
      await as(crew, "insert into scope_invites (scope_id, sub_id) values ($1, $2)", [pkg.id, s1.id]);
      const doc = "insert into documents (project_id, scope_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'bid_doc', $3, 'application/pdf', 10, $3)";
      await as(crew, doc, [job.id, null, "plans.pdf"]);
      await as(crew, doc, [job.id, pkg.id, "drywall-spec.pdf"]);
      await as(crew, doc, [job.id, other.id, "roof-spec.pdf"]);
      expect(await as(u1, "select file_name from documents")).toHaveLength(0); // still a draft
      await as(crew, "update scopes set status = 'bidding' where project_id = $1", [job.id]);
      const seen = await as<{ file_name: string }>(u1, "select file_name from documents order by file_name");
      expect(seen.map((x) => x.file_name)).toEqual(["drywall-spec.pdf", "plans.pdf"]);
      expect(await as(u2, "select file_name from documents")).toHaveLength(0); // not invited

      const [{ submit_bid: bidId }] = await as<{ submit_bid: string }>(u1, "select submit_bid($1, 48000, 'Level 4 finish', 'No texture')", [pkg.id]);
      const [b] = await admin<{ exclusions: string }>("select exclusions from sub_bids where id = $1", [bidId]);
      expect(b.exclusions).toBe("No texture");
      const mine = "insert into documents (project_id, sub_bid_id, doc_kind, file_name, content_type, size_bytes, storage_path, uploaded_by) values ($1, $2, 'bid', 'bid.pdf', 'application/pdf', 10, 'b.pdf', $3)";
      await as(u1, mine, [job.id, bidId, u1]);
      await expect(as(u2, mine, [job.id, bidId, u2])).rejects.toThrow(/row-level security/);
      expect(await as(u2, "select id from documents where doc_kind = 'bid'")).toHaveLength(0);
      expect(await as(crew, "select id from documents where sub_bid_id = $1", [bidId])).toHaveLength(1);

      // No estimate and no budget: awarding makes the Drywall line.
      await as(crew, "select award_bid($1)", [bidId]);
      const lines = await admin<{ name: string; budgeted_cost: string; committed_cost: string; source: string }>(
        "select name, budgeted_cost, committed_cost, source from budget_lines where project_id = $1", [job.id]);
      expect(lines).toEqual([{ name: "Drywall", budgeted_cost: "48000.00", committed_cost: "48000.00", source: "bid" }]);
      // Package is closed: no more bid PDFs.
      await expect(as(u1, mine, [job.id, bidId, u1])).rejects.toThrow(/row-level security/);
    });

    it("puts an award on the job's existing line for that trade", async () => {
      const [job] = await as<{ id: string }>(crew, "insert into projects (name) values ('Bid job 2') returning id");
      const [line] = await as<{ id: string }>(crew, "insert into budget_lines (project_id, name, category, budgeted_cost, price, source) values ($1, 'Electrical', 'Electrical', 30000, 30000, 'manual') returning id", [job.id]);
      const [s] = await as<{ id: string }>(crew, "insert into subs (name, trade) values ('Sparky', 'Electrical') returning id");
      const [pkg] = await as<{ id: string }>(crew, "insert into scopes (project_id, title, trade, status) values ($1, 'Electrical', 'Electrical', 'bidding') returning id", [job.id]);
      const [bid] = await admin<{ id: string }>("insert into sub_bids (scope_id, sub_id, amount, status) values ($1, $2, 29000, 'submitted') returning id", [pkg.id, s.id]);
      await as(crew, "select award_bid($1)", [bid.id]);
      const lines = await admin<{ id: string; budgeted_cost: string; committed_cost: string }>("select id, budgeted_cost, committed_cost from budget_lines where project_id = $1", [job.id]);
      expect(lines).toEqual([{ id: line.id, budgeted_cost: "30000.00", committed_cost: "29000.00" }]);
      const [sc] = await admin<{ budget_line_id: string }>("select budget_line_id from scopes where id = $1", [pkg.id]);
      expect(sc.budget_line_id).toBe(line.id);
    });
  });

  describe("equipment", () => {
    it("moves gear between the yard and jobs, logs each move, and hides it from clients and subs", async () => {
      const [job] = await as<{ id: string }>(crew, "insert into projects (name) values ('Gear job') returning id");
      const [a] = await as<{ id: string }>(crew, "insert into equipment (name, category, tag) values ('Spider box 50A', 'Spider box', 'SB-1') returning id");
      const [b] = await as<{ id: string }>(crew, "insert into equipment (name, quantity) values ('Fence panels', 40) returning id");
      await expect(as(crew, "insert into equipment (name, tag) values ('Other', 'sb-1')")).rejects.toThrow(/equipment_tag_idx/);
      const [{ move_equipment: n }] = await as<{ move_equipment: number }>(crew, "select move_equipment($1, $2, '2026-12-01', 'Truck 2')", [[a.id, b.id], job.id]);
      expect(n).toBe(2);
      const [{ move_equipment: again }] = await as<{ move_equipment: number }>(crew, "select move_equipment($1, $2)", [[a.id], job.id]);
      expect(again).toBe(0); // already there
      await as(crew, "select move_equipment($1, null, '2026-12-05')", [[a.id]]);
      const items = await admin<{ name: string; project_id: string | null; since: string }>("select name, project_id, to_char(since, 'YYYY-MM-DD') as since from equipment order by name");
      expect(items).toEqual([
        { name: "Fence panels", project_id: job.id, since: "2026-12-01" },
        { name: "Spider box 50A", project_id: null, since: "2026-12-05" },
      ]);
      const moves = await admin<{ to_project_id: string | null }>("select to_project_id from equipment_moves where equipment_id = $1 order by moved_on", [a.id]);
      expect(moves.map((m) => m.to_project_id)).toEqual([job.id, null]);
      expect(await as(clientUser, "select id from equipment")).toHaveLength(0);
      await expect(as(clientUser, "select move_equipment($1, null)", [[b.id]])).rejects.toThrow(/Not allowed/);
    });
  });

  describe("sub follow-up", () => {
    let job: string, sub: string, subUser: string, otherUser: string, pkg: string, bidId: string, contract: string;
    beforeAll(async () => {
      await admin("update company_settings set require_signed_contract = true, require_pay_waivers = true, require_waiver = false, require_paperwork = true");
    });

    it("tracks each invite: sent when the package goes out, opened, won't bid", async () => {
      [{ id: job }] = await as<{ id: string }>(crew, "insert into projects (name) values ('Follow-up job') returning id");
      [{ id: sub }] = await as<{ id: string }>(crew, "insert into subs (name, trade, email, insurance_expires, workers_comp_exempt, w9_received) values ('Mat-Su Framing', 'Framing', 'f@frame.com', current_date + 200, true, true) returning id");
      await admin("insert into documents (sub_id, doc_kind, file_name, content_type, size_bytes, storage_path) select id, 'insurance', 'coi.pdf', 'application/pdf', 10, 'subs/' || id || '/coi.pdf' from subs where id in ($1)", [sub]);
      const [other] = await as<{ id: string }>(crew, "insert into subs (name, trade, email) values ('Kenai Framing', 'Framing', 'k@frame.com') returning id");
      subUser = await signUp("f@frame.com");
      otherUser = await signUp("k@frame.com");
      [{ id: pkg }] = await as<{ id: string }>(crew, "insert into scopes (project_id, title, trade) values ($1, 'Framing', 'Framing') returning id", [job]);
      await as(crew, "insert into scope_invites (scope_id, sub_id) values ($1, $2), ($1, $3)", [pkg, sub, other.id]);
      const before = await admin<{ sent_at: string | null }>("select sent_at from scope_invites where scope_id = $1", [pkg]);
      expect(before.every((r) => r.sent_at === null)).toBe(true);
      await as(crew, "update scopes set status = 'bidding' where id = $1", [pkg]);
      const after = await admin<{ sent_at: string | null }>("select sent_at from scope_invites where scope_id = $1", [pkg]);
      expect(after.every((r) => r.sent_at !== null)).toBe(true);
      await as(subUser, "select sub_open_scope($1)", [pkg]);
      await as(otherUser, "select sub_bid_intent($1, 'wont_bid', 'Booked until spring')", [pkg]);
      const rows = await as<{ sub_id: string; viewed_at: string | null; response: string | null; response_note: string | null }>(
        crew, "select sub_id, viewed_at, response, response_note from scope_invites where scope_id = $1", [pkg]);
      const mine = rows.find((r) => r.sub_id === sub)!;
      const theirs = rows.find((r) => r.sub_id === other.id)!;
      expect(mine.viewed_at).not.toBeNull();
      expect(mine.response).toBeNull();
      expect(theirs).toMatchObject({ response: "wont_bid", response_note: "Booked until spring" });
      expect(theirs.viewed_at).not.toBeNull();
      // A sub sees only their own invite.
      expect(await as(subUser, "select sub_id from scope_invites")).toHaveLength(1);
    });

    it("makes subs answer every checklist item and keeps answers private", async () => {
      await as(crew, "insert into scope_items (scope_id, label, sort) values ($1, 'Permits', 1), ($1, 'Cleanup and haul-off', 2)", [pkg]);
      await as(crew, "insert into scope_items (scope_id, label, is_alternate, sort) values ($1, 'Upgrade to 2x6 walls', true, 3)", [pkg]);
      const items = await as<{ id: string; label: string }>(subUser, "select id, label from scope_items order by sort");
      expect(items.map((i) => i.label)).toEqual(["Permits", "Cleanup and haul-off", "Upgrade to 2x6 walls"]);
      [{ submit_bid: bidId }] = await as<{ submit_bid: string }>(subUser, "select submit_bid($1, 210000, null, null)", [pkg]);
      const part = JSON.stringify([{ item_id: items[0].id, answer: "in" }]);
      await expect(as(subUser, "select submit_bid_answers($1, $2::jsonb)", [bidId, part])).rejects.toThrow(/Answer every checklist item \(2 left\)/);
      const noPrice = JSON.stringify([
        { item_id: items[0].id, answer: "in" },
        { item_id: items[1].id, answer: "price" },
        { item_id: items[2].id, answer: "out" },
      ]);
      await expect(as(subUser, "select submit_bid_answers($1, $2::jsonb)", [bidId, noPrice])).rejects.toThrow(/Enter a price/);
      const full = JSON.stringify([
        { item_id: items[0].id, answer: "in" },
        { item_id: items[1].id, answer: "price", amount: "2500" },
        { item_id: items[2].id, answer: "price", amount: 18000 },
      ]);
      await as(subUser, "select submit_bid_answers($1, $2::jsonb)", [bidId, full]);
      const ans = await as<{ answer: string; amount: string | null }>(crew, "select answer, amount from bid_item_answers where bid_id = $1 order by amount nulls first", [bidId]);
      expect(ans).toEqual([{ answer: "in", amount: null }, { answer: "price", amount: "2500.00" }, { answer: "price", amount: "18000.00" }]);
      expect(await as(otherUser, "select * from bid_item_answers")).toHaveLength(0);
      expect(await as(otherUser, "select * from scope_items")).toHaveLength(3); // invited, so they see the checklist
      await expect(as(otherUser, "select submit_bid_answers($1, $2::jsonb)", [bidId, full])).rejects.toThrow(/Bid not found/);
    });

    it("copies the terms into the contract and holds invoices until the sub signs", async () => {
      await admin("update company_settings set subcontract_terms = 'Terms v1'");
      [{ award_bid: contract }] = await as<{ award_bid: string }>(crew, "select award_bid($1)", [bidId]);
      await admin("update company_settings set subcontract_terms = 'Terms v2'");
      // A draft is hidden from the sub and can't be signed.
      expect(await as(subUser, "select id from subcontracts where id = $1", [contract])).toHaveLength(0);
      await expect(as(subUser, "select sign_subcontract($1, 'Pat Framer')", [contract])).rejects.toThrow(/isn't yours/);
      await as(crew, "update subcontracts set scope_of_work = 'Frame it all', start_date = current_date + 10, finish_date = current_date + 40, special_terms = 'Crane day is the 14th', sent_at = now() where id = $1", [contract]);
      const [c] = await as<{ terms: string; signed_at: string | null; sign_required: boolean }>(subUser, "select terms, signed_at, sign_required from subcontracts where id = $1", [contract]);
      expect(c).toEqual({ terms: "Terms v1", signed_at: null, sign_required: true });
      const bill = "select submit_sub_invoice($1, $2, current_date, $3, 'Walls')";
      await expect(as(subUser, bill, [contract, "F-1", 50000])).rejects.toThrow(/sign your contract/);
      await expect(as(otherUser, "select sign_subcontract($1, 'Kenai Guy')", [contract])).rejects.toThrow(/isn't yours/);
      await expect(as(subUser, "select sign_subcontract($1, '  ')", [contract])).rejects.toThrow(/Type your full name/);
      await as(subUser, "select sign_subcontract($1, 'Pat Framer')", [contract]);
      const [signed] = await admin<{ signed_name: string; signed_how: string }>("select signed_name, signed_how from subcontracts where id = $1", [contract]);
      expect(signed).toEqual({ signed_name: "Pat Framer", signed_how: "portal" });
      await as(subUser, bill, [contract, "F-1", 50000]);
      // Signed: the wording is locked, but a change order can still move the price.
      await expect(as(crew, "update subcontracts set scope_of_work = 'Less' where id = $1", [contract])).rejects.toThrow(/wording is locked/);
      await expect(as(crew, "update subcontracts set finish_date = current_date + 90 where id = $1", [contract])).rejects.toThrow(/wording is locked/);
      await expect(as(crew, "update subcontracts set amount = amount + 1000 where id = $1", [contract])).rejects.toThrow(/price is locked/);
    });

    it("shows a sub the live schedule of their jobs, their own work marked, other trades without names", async () => {
      const [elec] = await as<{ id: string }>(crew, "insert into subs (name, trade) values ('Sparky Electric', 'Electrical') returning id");
      await as(crew, "insert into schedule_tasks (project_id, name, start_date, end_date, sub_id, sort) values ($1, 'Framing', current_date, current_date + 20, $2, 1), ($1, 'Rough electrical', current_date + 21, current_date + 30, $3, 2), ($1, 'Inspection', current_date + 31, current_date + 31, null, 3)", [job, sub, elec.id]);
      const rows = await as<{ name: string; mine: boolean; trade: string | null; project_name: string }>(subUser, "select name, mine, trade, project_name from sub_schedule()");
      expect(rows).toEqual([
        { name: "Framing", mine: true, trade: null, project_name: "Follow-up job" },
        { name: "Rough electrical", mine: false, trade: "Electrical", project_name: "Follow-up job" },
        { name: "Inspection", mine: false, trade: null, project_name: "Follow-up job" },
      ]);
      // A date moved by the office shows up right away.
      await as(crew, "update schedule_tasks set start_date = current_date + 25, end_date = current_date + 35 where name = 'Rough electrical' and project_id = $1", [job]);
      const [moved] = await as<{ start_date: Date }>(subUser, "select start_date from sub_schedule() where name = 'Rough electrical'");
      const [{ d }] = await admin<{ d: Date }>("select current_date + 25 as d");
      expect(moved.start_date).toEqual(d);
      // Someone with no contract or task on the job sees nothing from it.
      expect(await as(otherUser, "select * from sub_schedule()")).toHaveLength(0);
      expect(await as(crew, "select * from sub_schedule()")).toHaveLength(0);
      // Still only their own rows in the table itself.
      expect(await as(subUser, "select name from schedule_tasks where project_id = $1", [job])).toEqual([{ name: "Framing" }]);
    });

    /** Upload a waiver signed on paper, then record it. */
    const paper = async (user: string, invoiceId: string, kind: string) => {
      const [d] = await admin<{ id: string }>(
        "insert into documents (project_id, sub_invoice_id, doc_kind, file_name, content_type, size_bytes, storage_path) select project_id, id, 'waiver', 'w.pdf', 'application/pdf', 10, 'w/' || gen_random_uuid() from sub_invoices where id = $1 returning id",
        [invoiceId],
      );
      return as(user, "select record_paper_waiver($1, $2, $3)", [invoiceId, kind, d.id]);
    };
    const sign = (user: string, id: string, kind: string, name = "Pat Framer") => as(user, "select sign_lien_waiver($1, $2, $3, 'Owner', true)", [id, kind, name]);

    it("won't mark a bill paid until the checklist is green, including the last payment's unconditional waiver", async () => {
      const [i1] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-1'", [contract]);
      const [{ sub_invoice_pay_blockers: b0 }] = await as<{ sub_invoice_pay_blockers: string[] }>(crew, "select sub_invoice_pay_blockers($1)", [i1.id]);
      expect(b0).toEqual(["Approve it first", "Lien waiver for this invoice"]);
      await as(crew, "select approve_sub_invoice($1)", [i1.id]);
      const pay = "update sub_invoices set status = 'paid', paid_date = current_date where id = $1";
      await expect(as(crew, pay, [i1.id])).rejects.toThrow(/Not ready to pay Mat-Su Framing invoice F-1: Lien waiver for this invoice/);
      await paper(subUser, i1.id, "conditional");
      // An earlier payment (bills paid the same day count as one check, see pay-together.test.ts).
      await as(crew, "update sub_invoices set status = 'paid', paid_date = current_date - 3 where id = $1", [i1.id]);

      await as(subUser, "select submit_sub_invoice($1, 'F-2', current_date, 40000, 'Roof framing')", [contract]);
      const [i2] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-2'", [contract]);
      await as(crew, "select approve_sub_invoice($1)", [i2.id]);
      await paper(subUser, i2.id, "conditional");
      await expect(as(crew, pay, [i2.id])).rejects.toThrow(/Unconditional waiver for the last payment \(#F-1\)/);
      await paper(subUser, i1.id, "unconditional");
      // Expired insurance blocks payment too.
      await admin("update subs set insurance_expires = current_date - 1 where id = $1", [sub]);
      await expect(as(crew, pay, [i2.id])).rejects.toThrow(/Paperwork: Liability insurance \(expired/);
      await admin("update subs set insurance_expires = current_date + 200 where id = $1", [sub]);
      const [{ sub_invoice_pay_blockers: b2 }] = await as<{ sub_invoice_pay_blockers: string[] }>(crew, "select sub_invoice_pay_blockers($1)", [i2.id]);
      expect(b2).toEqual([]);
      await as(crew, "update sub_invoices set status = 'paid', paid_date = current_date - 1 where id = $1", [i2.id]);
      await expect(paper(otherUser, i2.id, "unconditional")).rejects.toThrow(/Invoice not found/);
    });

    it("takes a paper waiver only with its file, and an unconditional one only after payment", async () => {
      await as(subUser, "select submit_sub_invoice($1, 'F-U', current_date, 100, 'Blocking')", [contract]);
      const [iu] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-U'", [contract]);
      await expect(paper(subUser, iu.id, "unconditional")).rejects.toThrow(/only after you've been paid/);
      const [i1] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-1'", [contract]);
      await expect(paper(subUser, i1.id, "conditional")).rejects.toThrow(/isn't waiting on a conditional/);
      await expect(as(subUser, "select record_paper_waiver($1, 'unconditional', null)", [i1.id])).rejects.toThrow(/Add the signed waiver/);
      // The newer file replaces the older one, which stays on record as void.
      await paper(subUser, i1.id, "unconditional");
      expect(await admin("select 1 from lien_waivers where sub_invoice_id = $1 and kind = 'unconditional'", [i1.id])).toHaveLength(2);
      const [st] = await admin<{ waiver_status: string }>("select waiver_status from sub_invoices where id = $1", [i1.id]);
      expect(st.waiver_status).toBe("unconditional");
      await admin("delete from sub_invoices where id = $1", [iu.id]);
    });

    it("fills in lien waivers from the invoice and lets the sub sign them in the portal", async () => {
      await admin("update company_settings set name = 'MARS Investments LLC'");
      await as(crew, "update projects set address = '123 Spur Rd, Wasilla AK' where id = $1", [job]);
      await as(subUser, "select submit_sub_invoice($1, 'F-3', current_date, 12500, 'Decks', null, current_date - 10, current_date + 5)", [contract]);
      const [i3] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-3'", [contract]);
      // Nothing to sign until the job says who owns the property.
      await expect(as(subUser, "select lien_waiver_text($1, 'conditional')", [i3.id])).rejects.toThrow(/office still has to add the property owner/);
      await as(crew, "update projects set property_owner = 'Spur Holdings LLC' where id = $1", [job]);
      const [{ lien_waiver_text: cond }] = await as<{ lien_waiver_text: string }>(subUser, "select lien_waiver_text($1, 'conditional')", [i3.id]);
      expect(cond).toMatch(/^CONDITIONAL WAIVER, PROGRESS PAYMENT/);
      expect(cond).toContain("Signed by: Mat-Su Framing");
      expect(cond).toContain("Paid by: MARS Investments LLC");
      expect(cond).toContain("Property: 123 Spur Rd, Wasilla AK");
      expect(cond).toContain("Invoice: #F-3");
      expect(cond).toContain("Once we receive $12,500.00 and it clears");
      // Alaska: never past the signing day, even if the invoice runs ahead.
      const [{ today }] = await admin<{ today: string }>("select to_char(current_date, 'FMMonth FMDD, YYYY') as today");
      expect(cond).toContain(`Work through: ${today}`);
      expect(cond).toContain("Property owner: Spur Holdings LLC");
      await expect(as(otherUser, "select lien_waiver_text($1, 'conditional')", [i3.id])).rejects.toThrow(/Invoice not found/);

      await expect(sign(subUser, i3.id, "unconditional", "Pat Framer")).rejects.toThrow(/only after you've been paid/);
      await expect(sign(subUser, i3.id, "conditional", " ")).rejects.toThrow(/Type your full name/);
      await expect(sign(otherUser, i3.id, "conditional", "Kenai Guy")).rejects.toThrow(/Invoice not found/);
      await sign(subUser, i3.id, "conditional", "Pat Framer");
      await expect(sign(subUser, i3.id, "conditional", "Pat Framer")).rejects.toThrow(/already signed/);
      const [w] = await as<{ body: string; signed_name: string; amount: string }>(crew, "select body, signed_name, amount from lien_waivers where sub_invoice_id = $1", [i3.id]);
      expect(w).toMatchObject({ signed_name: "Pat Framer", amount: "12500.00" });
      expect(w.body).toContain("Property owner: Spur Holdings LLC");
      expect(await as(otherUser, "select id from lien_waivers")).toHaveLength(0);
      await expect(as(subUser, "update lien_waivers set amount = 1")).resolves.toEqual([]); // no rows writable
      // The signed wording stays as signed even if the settings change.
      await admin("update company_settings set waiver_conditional_text = 'Changed {amount}'");
      const [again] = await as<{ body: string }>(subUser, "select body from lien_waivers where sub_invoice_id = $1", [i3.id]);
      expect(again.body).toBe(w.body);

      // F-2 was paid without its unconditional waiver: the sub signs it in the portal, with the check #.
      const [i2] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-2'", [contract]);
      await as(crew, "update sub_invoices set paid_ref = '1043' where id = $1", [i2.id]);
      await as(crew, "select approve_sub_invoice($1)", [i3.id]);
      const pay = "update sub_invoices set status = 'paid', paid_date = current_date, paid_ref = 'Check #1050' where id = $1";
      await expect(as(crew, pay, [i3.id])).rejects.toThrow(/Unconditional waiver for the last payment \(#F-2\)/);
      const [{ lien_waiver_text: uncond }] = await as<{ lien_waiver_text: string }>(subUser, "select lien_waiver_text($1, 'unconditional')", [i2.id]);
      expect(uncond).toMatch(/^UNCONDITIONAL WAIVER/);
      expect(uncond).toContain("We received $40,000.00 by check #1043 on");
      await sign(subUser, i2.id, "unconditional", "Pat Framer");
      await as(crew, pay, [i3.id]);
      const [{ lien_waiver_text: u3 }] = await as<{ lien_waiver_text: string }>(subUser, "select lien_waiver_text($1, 'unconditional')", [i3.id]);
      expect(u3).toContain("by Check #1050 on");
      await sign(subUser, i3.id, "unconditional", "Pat Framer");
      const [st] = await admin<{ waiver_status: string }>("select waiver_status from sub_invoices where id = $1", [i3.id]);
      expect(st.waiver_status).toBe("unconditional");
      await admin("update company_settings set waiver_conditional_text = default");
    });

    it("asks for a new waiver when the office changes an invoice amount", async () => {
      await as(subUser, "select submit_sub_invoice($1, 'F-4', current_date, 5000, 'Stairs')", [contract]);
      const [i4] = await admin<{ id: string }>("select id from sub_invoices where subcontract_id = $1 and invoice_no = 'F-4'", [contract]);
      await sign(subUser, i4.id, "conditional", "Pat Framer");
      await as(crew, "update sub_invoices set amount = 4500 where id = $1", [i4.id]);
      const [st] = await admin<{ waiver_status: string }>("select waiver_status from sub_invoices where id = $1", [i4.id]);
      expect(st.waiver_status).toBe("none");
      // The old one is void, not gone.
      expect(await admin("select void_reason from lien_waivers where sub_invoice_id = $1", [i4.id])).toEqual([{ void_reason: "Replaced: the payment amount changed" }]);
      await sign(subUser, i4.id, "conditional", "Pat Framer");
    });

    it("keeps the email log for staff only", async () => {
      await admin("insert into email_log (kind, to_email, subject, body, status) values ('test', 'f@frame.com', 'Hi', 'Body', 'not_sent')");
      expect(await as(crew, "select id from email_log")).toHaveLength(1);
      expect(await as(subUser, "select id from email_log")).toHaveLength(0);
    });

    it("adds up each job's budget, spent and last log for the people who can see the job", async () => {
      const [t] = await as<{ budgeted: string; spent: string }>(crew, "select budgeted, spent from project_totals where project_id = $1", [job]);
      // Not job cost (After move-in lines, costs moved there) is left out.
      const [{ b }] = await admin<{ b: string }>(
        "select coalesce(sum(budgeted_cost), 0) as b from budget_lines where project_id = $1 and cost_counts(coalesce(nullif(category, ''), name), null)",
        [job],
      );
      const [{ c }] = await admin<{ c: string }>("select coalesce(sum(amount), 0) as c from cost_entries where project_id = $1 and cost_counts(category, cost_type)", [job]);
      expect(Number(t.budgeted)).toBe(Number(b));
      expect(Number(t.spent)).toBe(Number(c));
      expect(await as(subUser, "select * from project_totals")).toHaveLength(0);
      await db.query("begin");
      await db.query("set local role anon");
      await expect(db.query("select * from project_totals")).rejects.toThrow(/permission denied/);
      await db.query("rollback");
    });
  });

  describe("owner portal", () => {
    let job: string, contract: string;

    it("hides a draft owner contract, then lets only its owner sign it, setting the price and locking it", async () => {
      [{ id: job }] = await as<{ id: string }>(crew, "insert into projects (name, client_id, status) values ('Owner portal job', $1, 'bidding') returning id", [clientId]);
      // An approved change order from before the contract counts on top of it.
      const [co] = await as<{ id: string }>(crew, "insert into change_orders (project_id, title, price_change) values ($1, 'Early add', 1000) returning id", [job]);
      await as(crew, "select approve_change_order($1, 'Crew (approved in house)')", [co.id]);
      [{ id: contract }] = await as<{ id: string }>(crew, "insert into owner_contracts (project_id, kind, amount, scope_of_work) values ($1, 'fixed_price', 500000, 'Build it') returning id", [job]);
      const [t] = await admin<{ terms: string }>("select terms from owner_contracts where id = $1", [contract]);
      expect(t.terms).toMatch(/Payment/); // standard terms copied from Settings
      expect(await as(clientUser, "select id from owner_contracts")).toHaveLength(0); // draft
      await expect(as(clientUser, "select sign_owner_contract($1, 'Jane', null, null)", [contract])).rejects.toThrow(/not found/);
      await as(crew, "update owner_contracts set sent_at = now() where id = $1", [contract]);
      expect(await as(clientUser, "select id from owner_contracts")).toHaveLength(1);
      expect(await as(otherClientUser, "select id from owner_contracts")).toHaveLength(0);
      await expect(as(otherClientUser, "select sign_owner_contract($1, 'Bob', null, null)", [contract])).rejects.toThrow(/not found/);
      await expect(as(clientUser, "select sign_owner_contract($1, '  ', null, null)", [contract])).rejects.toThrow(/full name/);
      await expect(as(clientUser, "update owner_contracts set amount = 1 where id = $1 returning id", [contract])).resolves.toHaveLength(0);
      await as(clientUser, "select sign_owner_contract($1, 'Jane Smith', '1.2.3.4', 'phone')", [contract]);
      const [c] = await admin<{ signed_name: string; signed_how: string; signed_ip: string }>("select signed_name, signed_how, signed_ip from owner_contracts where id = $1", [contract]);
      expect(c).toEqual({ signed_name: "Jane Smith", signed_how: "portal", signed_ip: "1.2.3.4" });
      const [p] = await admin<{ contract_price: string; status: string }>("select contract_price, status from projects where id = $1", [job]);
      expect(p).toEqual({ contract_price: "501000.00", status: "signed" });
      await expect(as(crew, "update owner_contracts set amount = 1 where id = $1", [contract])).rejects.toThrow(/locked/);
      await expect(as(clientUser, "select sign_owner_contract($1, 'Jane Smith', null, null)", [contract])).rejects.toThrow(/already signed/);
    });

    it("keeps the IP when the owner approves a change order in the portal", async () => {
      const [co] = await as<{ id: string }>(crew, "insert into change_orders (project_id, title, price_change, status) values ($1, 'Heated floor', 2500, 'sent') returning id", [job]);
      await expect(as(otherClientUser, "select client_approve_change_order($1, 'Bob', null, null)", [co.id])).rejects.toThrow(/not found/);
      await as(clientUser, "select client_approve_change_order($1, 'Jane Smith', '5.6.7.8', 'browser')", [co.id]);
      const [r] = await admin<{ status: string; approved_ip: string }>("select status, approved_ip from change_orders where id = $1", [co.id]);
      expect(r).toEqual({ status: "approved", approved_ip: "5.6.7.8" });
      const [p] = await admin<{ contract_price: string }>("select contract_price from projects where id = $1", [job]);
      expect(p.contract_price).toBe("503500.00");
    });

    it("lets an owner ask for a change on their own job only, and staff answer it", async () => {
      await as(clientUser, "insert into owner_requests (project_id, title, created_by) values ($1, 'Bigger windows', $2)", [job, clientUser]);
      await expect(as(otherClientUser, "insert into owner_requests (project_id, title, created_by) values ($1, 'Mine', $2)", [job, otherClientUser])).rejects.toThrow();
      await expect(as(clientUser, "insert into owner_requests (project_id, title, created_by, status) values ($1, 'Done already', $2, 'done')", [job, clientUser])).rejects.toThrow();
      expect(await as(otherClientUser, "select id from owner_requests")).toHaveLength(0);
      expect(await as(clientUser, "update owner_requests set status = 'done' returning id")).toHaveLength(0);
      expect(await as(crew, "update owner_requests set status = 'done', staff_note = 'Included' where project_id = $1 returning id", [job])).toHaveLength(1);
    });

    it("shows the owner only files shared with them", async () => {
      await as(crew, "insert into documents (project_id, file_name, content_type, size_bytes, storage_path, doc_kind) values ($1, 'private.pdf', 'application/pdf', 10, 'op/private.pdf', 'file')", [job]);
      await as(crew, "insert into documents (project_id, file_name, content_type, size_bytes, storage_path, doc_kind, shared_with_client) values ($1, 'plans.pdf', 'application/pdf', 10, 'op/plans.pdf', 'file', true)", [job]);
      const seen = await as<{ file_name: string }>(clientUser, "select file_name from documents");
      expect(seen.map((d) => d.file_name)).toEqual(["plans.pdf"]);
      expect(await as(otherClientUser, "select file_name from documents")).toHaveLength(0);
    });

    it("gives the owner only the schedule staff sent: a date that moves later stays private until it's sent", async () => {
      const add = async (name: string, start: string | null, end: string | null) =>
        (await as<{ id: string }>(crew, "insert into schedule_tasks (project_id, name, start_date, end_date, notes, waiting_on) values ($1, $2, $3, $4, 'secret note', 'secret wait') returning id", [job, name, start, end]))[0].id;
      const steel = await add("Viking steel", "2027-03-01", "2027-03-10");
      const buffer = await add("Buffer, don't tell owner", "2027-03-11", "2027-03-20");
      const power = await add("Power", null, null);
      type Row = Record<string, unknown>;
      const view = (who: string) => as<Row>(who, "select name, to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e, state from owner_schedule_view()");
      const send = (who: string, items: unknown[]) => as(who, "select share_owner_schedule($1, $2::jsonb)", [job, JSON.stringify(items)]);
      const items = [{ id: steel, shown: true, name: "Steel frame" }, { id: buffer, shown: false, name: null }, { id: power, shown: true, name: " " }];

      expect(await view(clientUser)).toEqual([]); // nothing until it's sent
      await expect(send(clientUser, items)).rejects.toThrow(/team/);
      await send(crew, items);
      const sent = [{ name: "Steel frame", s: "2027-03-01", e: "2027-03-10", state: "next" }, { name: "Power", s: null, e: null, state: "next" }];
      expect(await view(clientUser)).toEqual(sent);
      expect(await view(otherClientUser)).toEqual([]);
      expect(await as(otherClientUser, "select * from owner_schedule_view($1)", [job])).toEqual([]);

      // The date slips, a task is renamed and a new one is added: the owner still sees what was sent.
      await as(crew, "update schedule_tasks set start_date = '2027-03-08', end_date = '2027-03-24' where id = $1", [steel]);
      await as(crew, "update schedule_tasks set name = 'Power (MEA is late)' where id = $1", [power]);
      const extra = await add("Redo bad slab", "2027-04-01", "2027-04-02");
      expect(await view(clientUser)).toEqual(sent);
      // Done and under way show on their own.
      await as(crew, "update schedule_tasks set percent_complete = 100 where id = $1", [steel]);
      expect((await view(clientUser))[0]).toEqual({ ...sent[0], state: "done" });

      // A task that wasn't on the screen when staff pressed the button isn't sent.
      await send(crew, items);
      expect((await view(clientUser)).map((r) => [r.name, r.e])).toEqual([["Steel frame", "2027-03-24"], ["Power (MEA is late)", null]]);
      // Hiding one takes it away. A task from another job can't be slipped in.
      await as(crew, "select share_owner_schedule($1, $2::jsonb)", [projectId, JSON.stringify([{ id: extra, shown: true, name: null }])]);
      await send(crew, [{ id: power, shown: false, name: null }]);
      expect((await view(clientUser)).map((r) => r.name)).toEqual(["Steel frame"]);

      // The owner can't get at the rows behind it. Staff can preview the job.
      expect(await as(clientUser, "select * from owner_schedule")).toEqual([]);
      expect(await as(clientUser, "select * from schedule_tasks")).toEqual([]);
      expect(await as(clientUser, "select * from schedule_task_changes")).toEqual([]);
      expect(await as(crew, "select * from owner_schedule_view($1)", [job])).toHaveLength(1);
      expect(await as(crew, "select * from owner_schedule_view()")).toEqual([]);
    });

    it("shows job updates to that job's owner only, and only staff write them", async () => {
      await as(crew, "insert into owner_updates (project_id, body) values ($1, 'Roof is on')", [job]);
      expect(await as(clientUser, "select body from owner_updates")).toEqual([{ body: "Roof is on" }]);
      expect(await as(otherClientUser, "select body from owner_updates")).toEqual([]);
      await expect(as(clientUser, "insert into owner_updates (project_id, body) values ($1, 'Hi')", [job])).rejects.toThrow();
      expect(await as(clientUser, "update owner_updates set body = 'x' returning id")).toEqual([]);
    });

    it("hides change orders the owner was never sent, unless they changed the price", async () => {
      const co = (title: string, extra: string) => as(crew, `insert into change_orders (project_id, title, price_change, sub_change, status, sent_at) values ($1, $2, ${extra})`, [job, title]);
      await co("Draft", "10, 0, 'draft', null");
      await co("Cancelled before sending", "10, 0, 'void', null");
      await co("Viking extra work", "0, 900, 'approved', null");
      await co("Cancelled after sending", "10, 0, 'void', now()");
      const seen = (await as<{ title: string }>(clientUser, "select title from client_change_orders()")).map((r) => r.title);
      expect(seen).toContain("Early add"); // approved in house, but it changed the price
      expect(seen).toContain("Cancelled after sending");
      for (const t of ["Draft", "Cancelled before sending", "Viking extra work"]) expect(seen).not.toContain(t);
    });

    it("stops a change order once the work it changes has started", async () => {
      const [t] = await as<{ id: string }>(crew, "insert into schedule_tasks (project_id, name, start_date, end_date) values ($1, 'SECRET framing', '2027-02-01', '2027-02-10') returning id", [job]);
      const add = async (title: string) =>
        (await as<{ id: string }>(crew, "insert into change_orders (project_id, title, price_change, before_task_id) values ($1, $2, 900, $3) returning id", [job, title, t.id]))[0].id;
      const late = await add("Late one");
      const draft = await add("Never sent");
      await as(crew, "update change_orders set status = 'sent', sent_at = now() where id = $1", [late]);
      const see = async () => (await as<Record<string, unknown>>(clientUser, "select *, to_char(work_starts, 'YYYY-MM-DD') as s from client_change_orders()")).find((c) => c.id === late)!;
      expect(await see()).toMatchObject({ s: "2027-02-01", work_started: false });
      await as(crew, "update schedule_tasks set status = 'in_progress' where id = $1", [t.id]);
      expect(await see()).toMatchObject({ work_started: true });
      expect(JSON.stringify(await see())).not.toContain("SECRET");
      await expect(as(clientUser, "select client_approve_change_order($1, 'Jane Smith', null, null)", [late])).rejects.toThrow(/already started/);
      await expect(as(crew, "update change_orders set status = 'sent', sent_at = now() where id = $1", [draft])).rejects.toThrow(/already started/);
      // Signed on paper before the work started: staff can still record it.
      await as(crew, "select approve_change_order($1, 'Jane Smith')", [late]);
      // Work from another job can't be picked.
      await expect(as(crew, "insert into change_orders (project_id, title, before_task_id) values ($1, 'Wrong job', $2)", [projectId, t.id])).rejects.toThrow(/isn't on this job/);
    });

    it("shows a buyer only their own sale's warranty, and takes their reports until it ends", async () => {
      const [s] = await as<{ id: string }>(crew, "insert into warranty_sales (project_id, unit, buyer, closed_on, client_id) values ($1, 'Unit 2', 'Jane', current_date - 30, $2) returning id", [projectId, clientId]);
      const [other] = await as<{ id: string }>(crew, "insert into warranty_sales (project_id, unit, closed_on) values ($1, 'Unit 3', current_date) returning id", [projectId]);
      await as(crew, "insert into todos (project_id, kind, title, warranty_sale_id) values ($1, 'warranty', 'SECRET ours', $2)", [projectId, s.id]);
      const report = (who: string, sale: string) => as<{ p: string }>(who, "select owner_report_problem($1, ' Faucet drips ', 'Kitchen', '') as p", [sale]);
      expect((await as<{ unit: string }>(clientUser, "select * from owner_warranties()")).map((r) => r.unit)).toEqual(["Unit 2"]);
      expect(await as(otherClientUser, "select * from owner_warranties()")).toEqual([]);
      expect(await as(clientUser, "select id from warranty_sales")).toEqual([]);
      expect((await report(clientUser, s.id))[0].p).toBe(projectId);
      expect((await as<{ title: string; done: boolean }>(clientUser, "select * from owner_warranty_reports()")).map((r) => [r.title, r.done])).toEqual([["Faucet drips", false]]);
      expect(await as(otherClientUser, "select * from owner_warranty_reports()")).toEqual([]);
      await expect(report(clientUser, other.id)).rejects.toThrow(/not found/);
      await expect(report(otherClientUser, s.id)).rejects.toThrow(/not found/);
      await as(crew, "update warranty_sales set ends_on = current_date - 3 where id = $1", [s.id]);
      await expect(report(clientUser, s.id)).rejects.toThrow(/has ended/);
      await admin("delete from todos where kind = 'warranty'");
      await admin("delete from warranty_sales");
    });

    it("runs the walk-through list: the owner sees it once open, adds, sends back, then signs", async () => {
      const [walkSub] = await as<{ id: string }>(owner, "insert into subs (name, email) values ('Walk Sub', 'walk@sub.com') returning id");
      const walkSubUser = await signUp("walk@sub.com");
      const [item] = await as<{ id: string }>(crew, "insert into todos (project_id, kind, title, notes, owner_shown, assigned_sub_id) values ($1, 'punch', 'Touch up paint', 'SECRET', true, $2) returning id", [job, walkSub.id]);
      await as(crew, "insert into todos (project_id, kind, title) values ($1, 'punch', 'Not for them')", [job]);
      const view = (who: string) => as<Record<string, unknown>>(who, "select * from owner_walkthrough_view()");
      const sign = (who: string) => as(who, "select sign_owner_walkthrough($1, 'Jane Smith', '1.1.1.1', 'phone')", [job]);
      const addTo = (who: string, titles: string[]) => as(who, "select owner_add_walkthrough($1, $2, 'Shop')", [job, titles]);
      const ready = () => as(crew, "update owner_walkthroughs set ready_at = now() where project_id = $1", [job]);
      expect(await view(clientUser)).toEqual([]); // not open yet
      await expect(addTo(clientUser, ["Too early"])).rejects.toThrow(/not found/);
      await as(crew, "insert into owner_walkthroughs (project_id, walk_on) values ($1, '2027-03-01')", [job]);
      expect((await view(clientUser)).map((r) => r.title)).toEqual(["Touch up paint"]);
      expect(JSON.stringify(await view(clientUser))).not.toContain("SECRET");
      expect(Object.keys((await view(clientUser))[0])).not.toContain("assigned_sub_id");
      expect(await as(clientUser, "select id from todos")).toEqual([]);
      // Nobody else's owner, and no sub.
      for (const who of [otherClientUser, walkSubUser]) {
        expect(await view(who)).toEqual([]);
        expect(await as(who, "select * from owner_walkthrough_view($1)", [job])).toEqual([]);
        expect(await as(who, "select project_id from owner_walkthroughs")).toEqual([]);
        await expect(addTo(who, ["Mine"])).rejects.toThrow(/not found/);
        await expect(sign(who)).rejects.toThrow(/not found/);
        await expect(as(who, "select owner_reopen_walkthrough_item($1, 'x')", [item.id])).rejects.toThrow(/not found/);
      }
      await expect(as(clientUser, "select my_open_walkthrough($1)", [job])).rejects.toThrow(/permission denied/);

      await ready();
      await addTo(clientUser, [" Door sticks ", ""]);
      await expect(addTo(clientUser, [" "])).rejects.toThrow(/Type what/);
      await expect(sign(clientUser)).rejects.toThrow(/still working/); // adding takes "ready" back
      await ready();
      await expect(sign(clientUser)).rejects.toThrow(/isn't finished/);
      await as(crew, "update todos set done_at = now() where project_id = $1 and owner_shown", [job]);
      await as(clientUser, "select owner_reopen_walkthrough_item($1, 'Still blotchy')", [item.id]);
      expect((await view(clientUser)).find((r) => r.id === item.id)).toMatchObject({ done: false, owner_note: "Still blotchy" });
      await as(crew, "update todos set done_at = now() where id = $1", [item.id]);
      await ready();
      // Staff can't write the signature in, only record it through the sign step.
      await expect(as(crew, "update owner_walkthroughs set signed_at = now() where project_id = $1", [job])).rejects.toThrow(/owner signs/);
      await sign(clientUser);
      const [w] = await admin<{ signed_how: string; signed_items: unknown[] }>("select signed_how, signed_items from owner_walkthroughs where project_id = $1", [job]);
      expect(w).toEqual({ signed_how: "portal", signed_items: [{ title: "Touch up paint", location: null }, { title: "Door sticks", location: "Shop" }] });
      await expect(sign(clientUser)).rejects.toThrow(/already signed/);
      await expect(addTo(clientUser, ["After"])).rejects.toThrow(/already signed/);
      await expect(as(crew, "delete from owner_walkthroughs where project_id = $1", [job])).rejects.toThrow(/signed off/);
    });
  });

  it("starts a new job like a past one in one step, and only for staff", async () => {
    const [src] = await as<{ id: string }>(crew, "insert into projects (name, square_feet, project_type, lender) values ('Bldg A', 8000, 'Flex', 'Northrim') returning id");
    const [s] = await as<{ id: string }>(crew, "insert into subs (name, trade) values ('Like Framing', 'Framing') returning id");
    const [sc] = await as<{ id: string }>(crew, "insert into scopes (project_id, title, trade, status) values ($1, 'Framing labor', 'Framing', 'bidding') returning id", [src.id]);
    await as(crew, "insert into scope_items (scope_id, label, sort) values ($1, 'Stairs', 0), ($1, 'Blocking', 1)", [sc.id]);
    await as(crew, "insert into scope_invites (scope_id, sub_id) values ($1, $2)", [sc.id, s.id]);
    await as(crew, "insert into sub_bids (scope_id, sub_id, amount) values ($1, $2, 99000)", [sc.id, s.id]);
    const tasks = JSON.stringify([
      { key: "t1", after_key: null, name: "Foundation", sub_id: null, start_date: "2027-05-03", end_date: "2027-05-16", planned_days: 14, sort: 0 },
      { key: "t2", after_key: "t1", name: "Framing", sub_id: s.id, start_date: "2027-05-17", end_date: "2027-06-15", planned_days: 30, sort: 1 },
      { key: "t3", after_key: null, name: "MEA power", sub_id: null, start_date: null, end_date: null, planned_days: 5, sort: 2 },
      { key: "t4", after_key: "t3", name: "Energize", sub_id: null, start_date: null, end_date: null, planned_days: 2, sort: 3 },
    ]);
    const budget = JSON.stringify([{ category: "Framing", amount: 150000 }, { category: "Concrete", amount: 75000 }, { category: "", amount: 5 }, { category: "Zero", amount: 0 }]);
    const args = [src.id, "Bldg B", 4000, 2, true, true, "2027-04-01", tasks, budget];
    const call = "select start_job_like($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb) as id";

    await expect(as(stranger, call, args)).rejects.toThrow(/staff/);

    const [{ id }] = await as<{ id: string }>(crew, call, args);
    const [p] = await admin<Record<string, unknown>>("select name, status, square_feet, units, project_type, lender, started_from_project_id from projects where id = $1", [id]);
    expect(p).toMatchObject({ name: "Bldg B", status: "lead", units: 2, project_type: "Flex", lender: "Northrim", started_from_project_id: src.id });
    expect(Number(p.square_feet)).toBe(4000);

    const scopes = await admin<{ id: string; status: string; bid_due: string }>("select id, status, to_char(bid_due, 'YYYY-MM-DD') as bid_due from scopes where project_id = $1", [id]);
    expect(scopes).toHaveLength(1);
    expect(scopes[0]).toMatchObject({ status: "draft", bid_due: "2027-04-01" });
    expect(await admin("select label from scope_items where scope_id = $1 order by sort", [scopes[0].id])).toEqual([{ label: "Stairs" }, { label: "Blocking" }]);
    expect(await admin("select sub_id from scope_invites where scope_id = $1", [scopes[0].id])).toEqual([{ sub_id: s.id }]);
    // Bids and prices never come along.
    expect(await admin("select id from sub_bids where scope_id = $1", [scopes[0].id])).toHaveLength(0);

    const t = await admin<{ name: string; start: string | null; after: string | null; planned_days: number; sub_id: string | null; base: string | null }>(
      `select t.name, to_char(t.start_date, 'YYYY-MM-DD') as start, a.name as after, t.planned_days, t.sub_id, to_char(t.baseline_start, 'YYYY-MM-DD') as base
         from schedule_tasks t left join schedule_tasks a on a.id = t.after_task_id where t.project_id = $1 order by t.sort`,
      [id],
    );
    expect(t).toEqual([
      { name: "Foundation", start: "2027-05-03", after: null, planned_days: 14, sub_id: null, base: "2027-05-03" },
      { name: "Framing", start: "2027-05-17", after: "Foundation", planned_days: 30, sub_id: s.id, base: "2027-05-17" },
      { name: "MEA power", start: null, after: null, planned_days: 5, sub_id: null, base: null },
      { name: "Energize", start: null, after: "MEA power", planned_days: 2, sub_id: null, base: null },
    ]);
    // A fresh job starts with a clean change history.
    expect(await admin("select id from schedule_task_changes where project_id = $1", [id])).toHaveLength(0);
    // When the undated task gets dates, the one waiting on it follows.
    await as(crew, "update schedule_tasks set start_date = '2027-07-01', end_date = '2027-07-05' where project_id = $1 and name = 'MEA power'", [id]);
    const [en] = await admin<{ s: string }>("select to_char(start_date, 'YYYY-MM-DD') as s from schedule_tasks where project_id = $1 and name = 'Energize'", [id]);
    expect(en.s).toBe("2027-07-06");

    const b = await admin<{ category: string; budgeted_cost: string; source: string }>("select category, budgeted_cost, source from budget_lines where project_id = $1 order by sort", [id]);
    expect(b.map((r) => [r.category, Number(r.budgeted_cost), r.source])).toEqual([["Framing", 150000, "manual"], ["Concrete", 75000, "manual"]]);

    // Without packages or invites: nothing from the bid side comes along.
    const [{ id: id2 }] = await as<{ id: string }>(crew, call, [src.id, "Bldg C", null, null, false, false, null, "[]", "[]"]);
    expect(await admin("select id from scopes where project_id = $1", [id2])).toHaveLength(0);
    await expect(as(crew, call, [src.id, "  ", null, null, false, false, null, "[]", "[]"])).rejects.toThrow(/name/);
    await admin("delete from projects where id = any($1)", [[id, id2, src.id]]);
    await admin("delete from subs where id = $1", [s.id]);
  });

  it("keeps who-owns-it notes for staff only", async () => {
    const [j] = await as<{ id: string }>(crew, "insert into projects (name) values ('Map job') returning id");
    await as(crew, "insert into scope_map_owners (project_id, item_key, handled_by) values ($1, 'temp power', 'Us')", [j.id]);
    expect(await as(crew, "select handled_by from scope_map_owners where project_id = $1", [j.id])).toEqual([{ handled_by: "Us" }]);
    expect(await as(stranger, "select * from scope_map_owners")).toEqual([]);
    await expect(as(stranger, "insert into scope_map_owners (project_id, item_key, handled_by) values ($1, 'x', 'Me')", [j.id])).rejects.toThrow();
    await expect(as(crew, "insert into scope_map_owners (project_id, item_key, handled_by) values ($1, 'y', '  ')", [j.id])).rejects.toThrow();
    await admin("delete from projects where id = $1", [j.id]);
  });

  it("keeps the building questionnaire for staff only, one per job", async () => {
    const [j] = await as<{ id: string }>(crew, "insert into projects (name) values ('Ballpark job') returning id");
    const add = "insert into building_facts (name, project_id, facts) values ('B', $1, $2)";
    await as(crew, add, [j.id, JSON.stringify({ bedrooms: 3 })]);
    expect(await as(owner, "select facts from building_facts where project_id = $1", [j.id])).toEqual([{ facts: { bedrooms: 3 } }]);
    await expect(as(crew, add, [j.id, "{}"])).rejects.toThrow(/unique/);
    for (const uid of [stranger, clientUser]) {
      expect(await as(uid, "select * from building_facts")).toEqual([]);
      await expect(as(uid, add, [null, "{}"])).rejects.toThrow();
    }
    await admin("delete from projects where id = $1", [j.id]);
    expect(await admin("select 1 from building_facts")).toEqual([]);
  });

  it("keeps the QuickBooks sign-in and automatic sending to the owner, off to start", async () => {
    await as(owner, "insert into qbo_connection (realm_id, access_token, refresh_token, access_expires_at) values ('1', 't', 'r', now())");
    const status = "select qbo_status() as s";
    const seen = (await as<{ s: Record<string, unknown> }>(crew, status))[0].s;
    expect(seen).toMatchObject({ connected: true, auto_send_bills: false, left_out_job_ids: [] });
    expect(JSON.stringify(seen)).not.toContain("token");
    await as(crew, "update qbo_connection set auto_send_bills = true, left_out_job_ids = array[gen_random_uuid()]");
    expect((await as<{ s: Record<string, unknown> }>(owner, status))[0].s).toMatchObject({ auto_send_bills: false, left_out_job_ids: [] });
    expect((await as<{ s: unknown }>(clientUser, status))[0].s).toBeNull();
    await admin("delete from qbo_connection");
  });

  it("keeps the owner's test sub and test client's jobs out of QuickBooks, and nobody else's", async () => {
    const [{ email }] = await admin<{ email: string }>("select email from auth.users where id = $1", [owner]);
    const alias = email.replace("@", "+qbo@");
    const [testSub] = await admin<{ id: string }>("insert into subs (name, email) values ('Practice Plumbing', $1) returning id", [alias.toUpperCase()]);
    const [realSub] = await admin<{ id: string }>("insert into subs (name, email) values ('Example Plumbing', 'office+bids@plumbing.example') returning id");
    const [testClient] = await admin<{ id: string }>("insert into clients (name, email) values ('Practice Client', $1) returning id", [alias]);
    const [testJob] = await admin<{ id: string }>("insert into projects (name, client_id) values ('Practice job', $1) returning id", [testClient.id]);
    const [realJob] = await admin<{ id: string }>("insert into projects (name) values ('Real job') returning id");
    const s = (await as<{ s: { test_sub_ids: string[]; test_job_ids: string[] } }>(crew, "select qbo_status() as s"))[0].s;
    expect(s.test_sub_ids).toContain(testSub.id);
    expect(s.test_sub_ids).not.toContain(realSub.id);
    expect(s.test_job_ids).toContain(testJob.id);
    expect(s.test_job_ids).not.toContain(realJob.id);
    await expect(as(crew, "select * from qbo_test_records()")).rejects.toThrow(/permission/);
    await admin("delete from projects where id in ($1, $2)", [testJob.id, realJob.id]);
    await admin("delete from subs where id in ($1, $2)", [testSub.id, realSub.id]);
    await admin("delete from clients where id = $1", [testClient.id]);
  });

  it("keeps the countertop quote for staff only, one at a time", async () => {
    const add = "insert into ballpark_quotes (item, supplier, sf_price, kitchen_sf) values ('countertops', 'Example Stone', $1, 50)";
    await as(crew, add, [50]);
    await expect(as(crew, add, [60])).rejects.toThrow(/unique/);
    await expect(as(crew, "update ballpark_quotes set kitchen_sf = 0")).rejects.toThrow(/check/);
    expect(await as(owner, "select supplier from ballpark_quotes")).toEqual([{ supplier: "Example Stone" }]);
    for (const uid of [stranger, clientUser]) {
      expect(await as(uid, "select * from ballpark_quotes")).toEqual([]);
      await expect(as(uid, add, [1])).rejects.toThrow();
    }
    await admin("delete from ballpark_quotes");
  });

  it("records a QuickBooks payment once, only the new money, and only for staff", async () => {
    const [p] = await as<{ id: string }>(crew, "insert into projects (name) values ('QBO pay job') returning id");
    const [inv] = await as<{ id: string }>(crew, "insert into client_invoices (project_id) values ($1) returning id", [p.id]);
    await as(crew, "insert into client_invoice_lines (invoice_id, description, amount) values ($1, 'Draw', 1000)", [inv.id]);
    await as(crew, "update client_invoices set status = 'sent' where id = $1", [inv.id]);
    // An older sync's two partial payments with the same reference still work.
    await as(crew, "insert into client_payments (invoice_id, amount, method, reference) values ($1, 100, 'QuickBooks', 'QuickBooks invoice 7'), ($1, 100, 'QuickBooks', 'QuickBooks invoice 7')", [inv.id]);
    const call = "select record_qbo_payment($1, $2, current_date, 'QuickBooks invoice 7') as added";
    expect(Number((await as<{ added: string }>(owner, call, [inv.id, 400]))[0].added)).toBe(200);
    // The same total again, or a smaller one from a stale read, adds nothing.
    expect(Number((await as<{ added: string }>(owner, call, [inv.id, 400]))[0].added)).toBe(0);
    expect(Number((await as<{ added: string }>(owner, call, [inv.id, 250]))[0].added)).toBe(0);
    const [{ total }] = await admin<{ total: string }>("select sum(amount) as total from client_payments where invoice_id = $1", [inv.id]);
    expect(total).toBe("400.00");
    await expect(as(stranger, call, [inv.id, 1000])).rejects.toThrow(/staff/);
    await expect(as(clientUser, call, [inv.id, 1000])).rejects.toThrow(/staff/);
    await admin("delete from projects where id = $1", [p.id]);
  });

  it("tracks sign-in activity, shows it only to the owner, and alerts once per sub visit", async () => {
    const [s] = await as<{ id: string }>(crew, "insert into subs (name, email) values ('Visit Electric', 'v@elec.com') returning id");
    const subUser = await signUp("v@elec.com");
    const rec = "select record_presence($1, $2, $3) as r";
    const first = (await as<{ r: { visit_id: string; is_new: boolean; role: string } }>(subUser, rec, ["/sub/bids", "Bids · Job Manager", 30]))[0].r;
    expect(first).toMatchObject({ is_new: true, role: "sub" });
    // Back within 15 minutes: same visit. On-screen time never passes the real time since the visit
    // started, however often the browser checks in.
    const again = (await as<{ r: { visit_id: string; is_new: boolean } }>(subUser, rec, ["/sub/bids", "Bids · Job Manager", 9999]))[0].r;
    expect(again).toMatchObject({ visit_id: first.visit_id, is_new: false });
    for (let i = 0; i < 100; i++) await as(subUser, rec, ["/sub/bids", "Bids · Job Manager", 60]);
    let [v] = await admin<{ active_seconds: number; current_page: string }>("select active_seconds, current_page from visits where id = $1", [first.visit_id]);
    expect(v.active_seconds).toBeLessThanOrEqual(3);
    expect(v.current_page).toBe("Bids · Job Manager");
    // A visit that began 10 minutes ago can take up to 10 minutes, and no more.
    await admin("update visits set started_at = now() - interval '10 minutes' where id = $1", [first.visit_id]);
    for (let i = 0; i < 12; i++) await as(subUser, rec, ["/sub/money", "Money · Job Manager", 60]);
    [v] = await admin<{ active_seconds: number; current_page: string }>("select active_seconds, current_page from visits where id = $1", [first.visit_id]);
    expect(v.active_seconds).toBeGreaterThanOrEqual(590);
    expect(v.active_seconds).toBeLessThanOrEqual(601);
    const [money] = await admin<{ active_seconds: number }>("select active_seconds from visit_pages where visit_id = $1 and path = '/sub/money'", [first.visit_id]);
    expect(money.active_seconds).toBeLessThanOrEqual(601);
    // After 15 minutes away it's a new visit.
    await admin("update visits set last_seen_at = now() - interval '16 minutes' where id = $1", [first.visit_id]);
    const later = (await as<{ r: { visit_id: string; is_new: boolean; alert_due: boolean } }>(subUser, rec, ["/sub", "Home", 0]))[0].r;
    expect(later).toMatchObject({ is_new: true, alert_due: true });
    expect(later.visit_id).not.toBe(first.visit_id);

    // Only the owner reads it. Crew, the sub and strangers see nothing.
    expect((await as(owner, "select id from visits where user_id = $1", [subUser])).length).toBe(2);
    expect(await as(owner, "select path from visit_pages where visit_id = $1 order by path", [first.visit_id])).toEqual([{ path: "/sub/bids" }, { path: "/sub/money" }]);
    expect(await as(crew, "select id from visits")).toEqual([]);
    expect(await as(subUser, "select id from visits")).toEqual([]);
    expect(await as(subUser, "select id from sign_ins")).toEqual([]);
    await expect(as(subUser, "insert into visits (user_id, role) values ($1, 'owner')", [subUser])).rejects.toThrow();
    await expect(as(subUser, "update visits set active_seconds = 99999")).rejects.toThrow();

    // The "tell the owner" for a visit is claimed once, by the sub's own visit only.
    const claim = "select claim_visit_alert($1) as ok";
    expect((await as<{ ok: boolean | null }>(stranger, claim, [later.visit_id]))[0].ok).toBeNull();
    expect((await as<{ ok: boolean | null }>(subUser, claim, [later.visit_id]))[0].ok).toBe(true);
    expect((await as<{ ok: boolean | null }>(subUser, claim, [later.visit_id]))[0].ok).toBeNull();
    expect((await as<{ r: { alert_due: boolean } }>(subUser, rec, ["/sub", "Home", 0]))[0].r.alert_due).toBe(false);
    // The email failed: the claim is given back, and the next check-in is due again.
    await as(stranger, "select release_visit_alert($1)", [later.visit_id]);
    expect((await as<{ r: { alert_due: boolean } }>(subUser, rec, ["/sub", "Home", 0]))[0].r.alert_due).toBe(false);
    await as(subUser, "select release_visit_alert($1)", [later.visit_id]);
    expect((await as<{ r: { alert_due: boolean } }>(subUser, rec, ["/sub", "Home", 0]))[0].r.alert_due).toBe(true);
    // Only for the first 10 minutes of a visit.
    await admin("update visits set started_at = now() - interval '11 minutes' where id = $1", [later.visit_id]);
    expect((await as<{ r: { alert_due: boolean } }>(subUser, rec, ["/sub", "Home", 0]))[0].r.alert_due).toBe(false);

    // Pending people and signed-out visitors aren't tracked.
    const pend = await signUp("nobody@nowhere.com");
    expect((await as<{ r: unknown }>(pend, rec, ["/pending", null, 0]))[0].r).toBeNull();
    await admin("delete from subs where id = $1", [s.id]);
  });

  it("keeps Jarvis's question log for the owner's eyes only, written by the server alone", async () => {
    await admin("insert into jarvis_questions (user_id, how, question, status) values ($1, 'typed', 'What is on today?', 'answered')", [owner]);
    expect(await as(owner, "select question from jarvis_questions")).toEqual([{ question: "What is on today?" }]);
    expect(await as(crew, "select question from jarvis_questions")).toEqual([]);
    expect(await as(stranger, "select question from jarvis_questions")).toEqual([]);
    await expect(as(owner, "insert into jarvis_questions (user_id, how) values ($1, 'typed')", [owner])).rejects.toThrow();
    await expect(as(owner, "update jarvis_questions set cost_cents = 0")).rejects.toThrow();
  });

  it("keeps test logins owner-only, written by the server alone", async () => {
    const [ts] = await as<{ id: string }>(owner, "insert into subs (name, email) values ('Test Sub', 'owner+testsub@example.com') returning id");
    const tsUser = await signUp("owner+testsub@example.com");
    await admin("insert into test_logins (kind, user_id, record_id, added_by) values ('sub', $1, $2, $3)", [tsUser, ts.id, owner]);
    expect(await as(owner, "select kind from test_logins")).toEqual([{ kind: "sub" }]);
    expect(await as(crew, "select kind from test_logins")).toEqual([]);
    expect(await as(tsUser, "select kind from test_logins")).toEqual([]);
    await expect(as(owner, "insert into test_logins (kind, user_id, record_id, added_by) values ('client', $1, $1, $1)", [owner])).rejects.toThrow();
    await expect(as(crew, "update test_logins set user_id = $1", [crew])).rejects.toThrow();
    await admin("delete from test_logins");
    await admin("delete from subs where id = $1", [ts.id]);
  });

  it("anonymous visitors get nothing", async () => {
    await db.query("begin");
    await db.query("set local role anon");
    const rows = (await db.query("select id from projects")).rows;
    await db.query("rollback");
    expect(rows).toHaveLength(0);
    await db.query("begin");
    await db.query("set local role anon");
    await expect(db.query("select get_client_estimate($1)", [estimateId])).rejects.toThrow(/permission denied/);
    await db.query("rollback");
  });
});
