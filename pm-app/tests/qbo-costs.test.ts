// Costs read from QuickBooks: right job, right trade, right sign, never twice, and never shown to an AI.
import { beforeAll, describe, expect, it } from "vitest";
import { defaultType } from "@/lib/cost-groups";
import { costLines, placeCosts, type Books, type Txn } from "@/lib/qbo-costs";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
const { asAdmin, asUser } = await import("@/lib/local/db");
const { TOOLS } = await import("@/lib/mcp/tools");

const accounts = [
  { Id: "1", Name: "Lumber and materials", AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" },
  { Id: "2", Name: "Paving", AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" },
  { Id: "3", Name: "Construction loan", AccountType: "Long Term Liability" },
  { Id: "4", Name: "Buildings", AccountType: "Fixed Asset", AccountSubType: "Buildings" },
  { Id: "5", Name: "Construction interest", AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" },
  { Id: "6", Name: "Site utilities", AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" },
  { Id: "7", Name: "Cost of buildings sold", AccountType: "Cost of Goods Sold" },
  { Id: "8", Name: "Repairs and maintenance", AccountType: "Expense" },
  { Id: "9", Name: "Subcontractors", AccountType: "Cost of Goods Sold" },
];
const line = (Id: string, Amount: number, acct: string, job?: string) => ({
  Id, Amount, DetailType: "AccountBasedExpenseLineDetail",
  AccountBasedExpenseLineDetail: { AccountRef: { value: acct }, ...(job ? { CustomerRef: { value: "9", name: job } } : {}) },
});
const je = (Id: string, Amount: number, acct: string, PostingType: "Debit" | "Credit", job = "Example job") => ({
  Id, Amount, DetailType: "JournalEntryLineDetail",
  JournalEntryLineDetail: { PostingType, AccountRef: { value: acct }, Entity: { Type: "Customer", EntityRef: { value: "9", name: job } } },
});
const books = (b: Partial<Books>): Books => ({ purchases: [], bills: [], credits: [], journals: [], accounts, items: [], ...b });
const read = (b: Partial<Books>, sent: string[] = [], ours: Parameters<typeof costLines>[2] = [], billAccount = "Construction in progress") => costLines(books(b), new Set(sent), ours, billAccount);

describe("reading costs", () => {
  it("reads each line of a card charge with its own job, and a refund as money back", () => {
    const charge: Txn = { Id: "10", TxnDate: "2027-01-05", EntityRef: { value: "1", name: "Example Lumber" }, Line: [line("1", 100, "1", "Example job"), line("2", 40, "1", "Client Co:Second job")] };
    const refund: Txn = { Id: "11", Credit: true, Line: [line("1", 25, "1", "Example job")] };
    expect(read({ purchases: [charge, refund] }).map((c) => [c.key, c.amount, c.job])).toEqual([
      ["Purchase:10:1", 100, "Example job"], ["Purchase:10:2", 40, "Second job"], ["Purchase:11:1", -25, "Example job"],
    ]);
  });
  it("splits a loan payment: the interest is a cost, the principal isn't", () => {
    const pay: Txn = { Id: "12", Line: [line("1", 900, "3", "Example job"), line("2", 100, "5", "Example job")] };
    expect(read({ purchases: [pay] })).toMatchObject([{ account: "Construction interest", amount: 100 }]);
  });
  it("skips bills Job Manager sent, by link, by note, or typed in by hand there", () => {
    const bill = (Id: string, x: Partial<Txn> = {}): Txn => ({ Id, TxnDate: "2027-01-05", DocNumber: "INV-1", VendorRef: { value: "1", name: "Example Paving" }, Line: [line("1", 900, "2", "Example job")], ...x });
    const ours = [{ vendor: "example paving", number: "INV-1", date: "2027-01-02", amounts: [1000, 900] }];
    expect(read({ bills: [bill("20")] }, ["20"])).toEqual([]);
    expect(read({ bills: [bill("21", { PrivateNote: "Sent by Job Manager" })] })).toEqual([]);
    expect(read({ bills: [bill("22")] }, [], ours)).toEqual([]);
    expect(read({ bills: [bill("23", { DocNumber: "INV-2" })] }, [], ours)).toHaveLength(1);
  });
  it("counts a correcting journal entry, but not the one that closes out a finished building", () => {
    const fix: Txn = { Id: "30", Line: [je("1", 50, "1", "Credit"), je("2", 50, "2", "Debit")] };
    const close: Txn = { Id: "31", Line: [je("1", 500, "2", "Credit"), je("2", 500, "4", "Debit")] };
    expect(read({ journals: [fix, close] }).map((c) => c.amount)).toEqual([-50, 50]);
  });
  it("doesn't count the entry that moves a sold building out, or the one that undoes it", () => {
    const sold: Txn = { Id: "32", Line: [je("1", 500, "2", "Credit"), je("2", 500, "7", "Debit")] };
    const undo: Txn = { Id: "33", Line: [je("1", 500, "2", "Debit"), je("2", 500, "7", "Credit")] };
    const moved: Txn = { Id: "34", Line: [je("1", 60, "2", "Credit"), je("2", 60, "9", "Debit", "Client job")] };
    expect(read({ journals: [sold, undo, moved] }).map((c) => [c.job, c.amount])).toEqual([["Example job", -60], ["Client job", 60]]);
  });
  it("keeps a repair after move-in on the job but out of what it cost to build", () => {
    const fix: Txn = { Id: "35", Line: [line("1", 80, "8", "Example job")] };
    const costs = read({ purchases: [fix] });
    const lines = [{ id: "l1", project_id: "a", name: "Repairs and maintenance" }];
    const [own] = placeCosts(costs, [{ id: "a", name: "Example job" }], lines);
    expect(own).toMatchObject({ project_id: "a", budget_line_id: null, category: "After move-in: Repairs and maintenance", amount: 80 });
    expect(defaultType(own.category)).toBe("not_job_cost");
    // A client's job is all expenses, so there it counts.
    expect(placeCosts(costs, [{ id: "a", name: "Example job", client_id: "c" }], lines)[0]).toMatchObject({ budget_line_id: "l1" });
    // And in books where the account for sub bills is an expense itself.
    expect(read({ purchases: [fix] }, [], [], "Repairs and maintenance")[0].expense).toBe(false);
  });
  it("stops when it can't tell what an account is", () => {
    expect(() => read({ purchases: [{ Id: "40", Line: [line("1", 5, "999")] }] })).toThrow(/Nothing was changed/);
  });
});

describe("placing costs", () => {
  const cost = (account: string, job: string | null) => ({ expense: false, key: "k", date: null, vendor: null, number: null, description: null, account, amount: 1, job });
  const jobs = [{ id: "a", name: "Example job" }, { id: "b", name: "Twin" }, { id: "c", name: "twin" }];
  it("uses the job's own budget line for the trade, and the right cost type", () => {
    const lines = [{ id: "l1", project_id: "a", name: "Utilities" }, { id: "l2", project_id: "b", name: "Paving" }];
    const [u, p, i] = placeCosts([cost("Site utilities", "example job"), cost("Paving", "Example job"), cost("Construction interest", "Example job")], jobs, lines);
    expect(u).toMatchObject({ project_id: "a", budget_line_id: "l1", category: "Utilities" });
    expect(p).toMatchObject({ project_id: "a", budget_line_id: null, category: "Paving" });
    expect(defaultType(i.category)).toBe("interest");
  });
  it("leaves a cost for a person when the job is missing, unknown or named twice", () => {
    for (const j of [null, "Nope", "Twin"]) expect(placeCosts([cost("Paving", j)], jobs, [])[0].project_id).toBeNull();
  });
});

describe("saving costs", () => {
  let owner = "";
  let crew = "";
  let job = "";
  const row = (key: string, amount: number, project_id: string | null = job) => ({ key, date: "2027-01-05", vendor: "Example Lumber", number: null, description: null, account: "Paving", amount, category: "Paving", project_id, budget_line_id: null, qbo_job: null });
  const apply = (rows: unknown[], uid = owner, from = "2027-01-01") =>
    asUser(uid, (tx) => tx.query<{ r: { added: number; removed: number } }>("select public.apply_qbo_costs($1::date, $2::jsonb) as r", [from, rows])).then((x) => x.rows[0].r);
  const q = async <T,>(sql: string) => (await asAdmin((db) => db.query<T>(sql))).rows;

  beforeAll(async () => {
    const user = async (email: string, role: string) => {
      const id = (await asAdmin((db) => db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]))).rows[0].id;
      await asAdmin((db) => db.query("update public.profiles set role = $2 where id = $1", [id, role]));
      return id;
    };
    owner = await user("owner@example.com", "owner");
    crew = await user("crew@example.com", "crew");
    job = (await q<{ id: string }>("insert into public.projects (name, status, square_feet, use_for_pricing) values ('Example job', 'active', 100, true) returning id"))[0].id;
    await asAdmin((db) => db.query("insert into public.cost_entries (project_id, vendor, category, amount, source) values ($1, 'Example Yard', 'Framing', 1000, 'manual')", [job]));
    await q("insert into public.qbo_connection (realm_id, access_token, refresh_token, access_expires_at, costs_from) values ('x', 'x', 'x', now(), '2027-01-01')");
  }, 60000);

  it("adds once, updates in place, keeps a cost type picked here, and drops what's gone", async () => {
    expect(await apply([row("Purchase:1:1", 77.77), row("Purchase:2:1", 5), row("Purchase:3:1", 9, null)])).toEqual({ added: 2, removed: 0 });
    await q("update public.cost_entries set cost_type = 'soft' where qbo_key = 'Purchase:1:1'");
    await q("update public.qbo_loose_costs set not_job_cost = true");
    expect(await apply([row("Purchase:1:1", 88.88), row("Purchase:3:1", 9, null)])).toEqual({ added: 0, removed: 1 });
    expect(await q("select qbo_key, amount::float8 as amount, cost_type from public.cost_entries where source = 'quickbooks'")).toEqual([{ qbo_key: "Purchase:1:1", amount: 88.88, cost_type: "soft" }]);
    expect(await q("select not_job_cost from public.qbo_loose_costs")).toEqual([{ not_job_cost: true }]);
    expect(await q("select count(*)::int as n from public.cost_entries where source = 'manual'")).toEqual([{ n: 1 }]);
  });
  it("is for owners only, and stops if the start date changed", async () => {
    await expect(apply([], crew)).rejects.toThrow(/Only an owner/);
    await expect(apply([], owner, "2026-01-01")).rejects.toThrow(/start date changed/);
  });
  it("never tells an AI tool these amounts, and says something was left out", async () => {
    const ctx = { userId: owner, origin: "https://jobs.example.com" } as never;
    for (const [name, args] of [["list_jobs", {}], ["get_job", { job: "Example job" }], ["get_job_costs", { job: "Example job" }], ["compare_costs", {}]] as const) {
      const text = JSON.stringify(await TOOLS.find((t) => t.name === name)!.run(args, ctx));
      expect(text, name).toMatch(/left out of every number/);
      expect(text, name).toContain("1000");
      expect(text, name).not.toMatch(/88\.88|1088|Example Lumber/);
    }
  });
  it("keeps those amounts away from AI tools when they were copied into another job's budget or a draw", async () => {
    const budget = [{ category: "Paving", amount: 8888 }, { category: "Framing", amount: 4321 }];
    const id = (await asUser(owner, (tx) => tx.query<{ id: string }>(
      "select public.start_job_like($1, 'Copied job', null, null, false, false, null, '[]'::jsonb, $2::jsonb) as id", [job, budget]))).rows[0].id;
    expect(await q("select category, from_quickbooks from public.budget_lines order by sort")).toEqual([
      { category: "Paving", from_quickbooks: true }, { category: "Framing", from_quickbooks: false },
    ]);
    // A copy of the copy is marked too.
    await asUser(owner, (tx) => tx.query("select public.start_job_like($1, 'Second copy', null, null, false, false, null, '[]'::jsonb, $2::jsonb)", [id, budget]));
    expect(await q("select id from public.budget_lines where from_quickbooks")).toHaveLength(2);
    // A draw on the first job, filled in from its spending.
    await q(`with l as (insert into public.budget_lines (project_id, name, category, budgeted_cost, price) values ('${job}', 'Paving', 'Paving', 2000, 2000) returning id),
      d as (insert into public.draws (project_id, number, status) values ('${job}', 1, 'draft') returning id)
      insert into public.draw_lines (draw_id, budget_line_id, amount) select d.id, l.id, 7654 from l, d`);
    await q("update public.draws set status = 'submitted'");

    const ctx = { userId: owner, origin: "https://jobs.example.com" } as never;
    const ask = async (name: string, args: object) => JSON.stringify(await TOOLS.find((t) => t.name === name)!.run(args as never, ctx));
    for (const [name, args] of [["get_job", { job: "Copied job" }], ["get_job_costs", { job: "Copied job" }], ["list_jobs", { status: "all" }]] as const) {
      const text = await ask(name, args);
      expect(text, name).toMatch(/left out of every number/);
      expect(text, name).toContain("4321");
      expect(text, name).not.toMatch(/8888|13209/);
    }
    expect(await ask("get_job_costs", { job: "Example job" })).not.toContain("7654");
  });
});
