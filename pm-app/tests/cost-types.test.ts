// Cost types: the category mapping, a type picked on one cost row, and
// "Not job cost" rows left out of every total (made-up numbers throughout).
// The database part runs on an in-memory copy of the built-in database.
import { beforeAll, describe, expect, it } from "vitest";
import {
  COST_TYPES,
  countsAsJobCost,
  defaultType,
  effectiveType,
  parseCostTypes,
  rowPortions,
} from "@/lib/cost-groups";
import { buildBudget, costsByRow, rowKey } from "@/lib/budget";
import { carryCostTypes, ledgerKey, snapshotKey } from "@/lib/cost-type-carry";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

describe("defaultType", () => {
  it("maps the categories in use to the development cost types", () => {
    const cases: [string, string][] = [
      ["Land & Closing", "land"],
      ["Framing & Siding", "hard"],
      ["Lumber & Building Materials", "hard"],
      ["Engineered lumber", "hard"],
      ["General conditions", "hard"],
      ["Uncategorized", "hard"],
      ["Permits, Engineering & Inspections", "soft"],
      ["Architect fees", "soft"],
      ["Survey", "soft"],
      ["Plans & Printing", "soft"],
      ["Project Management", "soft"],
      ["Admin & Office", "soft"],
      ["Advertising", "soft"],
      ["Screening Fees", "soft"],
      ["Bank Fees", "soft"],
      ["Software & Misc", "soft"],
      ["Loan Interest", "interest"],
      ["Interest & Financing", "interest"],
      ["Construction loan interest", "interest"],
      ["Loan Closing & Fees", "loan_fees"],
      ["Appraisal & Loan Costs", "loan_fees"],
      ["Lender inspections", "loan_fees"],
      ["Insurance", "insurance_taxes"],
      ["Taxes & Fees", "insurance_taxes"],
      ["Temp Heat & Fuel", "site_running"],
      ["Utilities (build)", "site_running"],
      ["Snow Removal", "site_running"],
      ["HOA Dues", "site_running"],
      ["After move-in", "not_job_cost"],
      ["After move-in maintenance payroll", "not_job_cost"],
      // After move-in wins over words that would match another type.
      ["After move-in loan interest", "not_job_cost"],
    ];
    for (const [category, type] of cases) expect(defaultType(category), category).toBe(type);
  });

  it("ignores case and spaces, and treats no category as a hard cost", () => {
    expect(defaultType("  loan INTEREST ")).toBe("interest");
    expect(defaultType("  After Move-In ")).toBe("not_job_cost");
    expect(defaultType(null)).toBe("hard");
    expect(defaultType("")).toBe("hard");
  });
});

describe("a type picked on one row", () => {
  it("wins over the category's, and blank or unknown falls back to the category", () => {
    expect(effectiveType({ category: "Loan Interest", cost_type: "not_job_cost" })).toBe("not_job_cost");
    expect(effectiveType({ category: "After move-in", cost_type: "hard" })).toBe("hard");
    expect(effectiveType({ category: "Loan Interest", cost_type: null })).toBe("interest");
    expect(effectiveType({ category: "Loan Interest", cost_type: "bogus" })).toBe("interest");
    expect(countsAsJobCost({ category: "After move-in", cost_type: null })).toBe(false);
    expect(countsAsJobCost({ category: "After move-in", cost_type: "hard" })).toBe(true);
  });

  it("reads type names typed by a person, including the old ones", () => {
    expect(parseCostTypes("soft")).toEqual(["soft"]);
    expect(parseCostTypes("Soft costs")).toEqual(["soft"]);
    expect(parseCostTypes("Not job cost")).toEqual(["not_job_cost"]);
    expect(parseCostTypes("Construction")).toEqual(["hard", "soft"]);
    expect(parseCostTypes("Loan and financing")).toEqual(["interest", "loan_fees"]);
    expect(parseCostTypes("nonsense")).toBeNull();
  });
});

// One job's costs. April interest is construction interest; November interest
// was moved to Not job cost; one After move-in bill was moved back.
const LINES = [
  { id: "l-int", name: "Loan Interest", category: "Loan Interest", sort: 1, budgeted_cost: 2000, committed_cost: 0, source: "manual", finished: false },
  { id: "l-con", name: "Concrete", category: "Concrete", sort: 2, budgeted_cost: 3000, committed_cost: 0, source: "manual", finished: false },
  { id: "l-ami", name: "After move-in", category: "After move-in", sort: 3, budgeted_cost: 900, committed_cost: 0, source: "manual", finished: false },
];
const COSTS = [
  { id: "c1", budget_line_id: "l-int", category: "Loan Interest", cost_type: null, amount: 1000 }, // April
  { id: "c2", budget_line_id: "l-int", category: "Loan Interest", cost_type: "not_job_cost", amount: 800 }, // November
  { id: "c3", budget_line_id: null, category: "Engineering", cost_type: null, amount: 500 },
  { id: "c4", budget_line_id: "l-con", category: "Concrete", cost_type: null, amount: 3000 },
  { id: "c5", budget_line_id: "l-ami", category: "After move-in", cost_type: null, amount: 200 },
  { id: "c6", budget_line_id: "l-ami", category: "After move-in", cost_type: "hard", amount: 100 },
  { id: "c7", budget_line_id: null, category: "Uncategorized", cost_type: null, amount: 50 },
];
const budgetOf = (costs = COSTS, drawLines: Record<string, unknown>[] = []) =>
  buildBudget({ lines: LINES, costs, drawLines, contracts: [], billedInvoices: [], jobDone: false });

describe("buildBudget with Not job cost rows", () => {
  it("leaves them out of spent, budget, projected and the type totals, without losing them", () => {
    const b = budgetOf();
    expect(b.totals.actual).toBe(4650);
    expect(b.totals.budget).toBe(5000); // the After move-in line's budget is left out
    expect(b.excluded).toEqual({ actual: 1000, budget: 900, count: 2 });
    expect(b.forecast.spent).toBe(4650);
    // Interest line: budget 2,000, spent 1,000 on the job; projected stays its budget.
    const interest = b.rows.find((r) => r.id === "l-int")!;
    expect(interest).toMatchObject({ actual: 1000, remaining: 1000, projected: 2000, spentByType: { interest: 1000 } });
    expect(b.totals.projected).toBe(2000 + 3000 + 500 + 100 + 50);
    const spent = Object.fromEntries(b.byType.map((t) => [t.type, t.spent]));
    expect(spent).toMatchObject({ interest: 1000, soft: 500, hard: 3150, land: 0 });
    expect(b.byType.reduce((s, t) => s + t.spent, 0)).toBe(b.totals.actual);
    // Every cost is on exactly one row, job cost or not.
    expect(b.allRows.reduce((s, r) => s + r.actual, 0)).toBe(5650);
  });

  it("puts a cost moved back from After move-in on a job-cost row of its own", () => {
    const b = budgetOf();
    const back = b.rows.find((r) => r.label === "After move-in")!;
    expect(back).toMatchObject({ id: null, jobCost: true, actual: 100, spentByType: { hard: 100 } });
    expect(b.notJobCostRows.find((r) => r.id === "l-ami")!.actual).toBe(200);
  });

  it("keeps draws made on a line that is now left out", () => {
    const b = budgetOf(COSTS, [{ budget_line_id: "l-ami", amount: 150 }, { budget_line_id: "l-con", amount: 1000 }]);
    expect(b.allRows.map((r) => r.id).filter(Boolean)).toEqual(["l-int", "l-con", "l-ami"]);
    expect(b.totals.drawn).toBe(1150);
  });

  it("gives each row the same bills its Spent adds up to", () => {
    const b = budgetOf();
    const bills = costsByRow(b.allRows, COSTS);
    for (const r of b.allRows) {
      const sum = (bills.get(rowKey(r)) ?? []).reduce((s, c) => s + c.amount, 0);
      expect(sum, r.label).toBe(r.actual);
    }
  });

  it("matches the totals with no types picked to what they were before", () => {
    const plain = COSTS.filter((c) => !c.category.startsWith("After")).map((c) => ({ ...c, cost_type: null }));
    const b = budgetOf(plain);
    expect(b.totals.actual).toBe(1000 + 800 + 500 + 3000 + 50);
    expect(b.excluded.count).toBe(0);
  });
});

describe("rowPortions", () => {
  it("splits a row by type and adds what's above spent under the category's type", () => {
    const parts = rowPortions({ label: "Loan Interest", actual: 1000, spentByType: { interest: 900, loan_fees: 100 } }, 2500);
    expect(parts).toEqual([
      { type: "interest", amount: 2400 },
      { type: "loan_fees", amount: 100 },
    ]);
    expect(rowPortions({ label: "Framing", actual: 40 }, 40)).toEqual([{ type: "hard", amount: 40 }]);
  });
});

describe("keeping picked types through a Yardi re-import", () => {
  const bill = (o: Record<string, unknown>) => ({
    entry_date: "2026-11-05", vendor: "Northrim Bank", invoice_no: "INT-11", amount: 800, account: "Interest", description: "November interest", ...o,
  });

  it("puts the type back on the same bill, even after it was paid", () => {
    const old = [bill({ cost_type: "not_job_cost", payment_no: null })];
    const next = [bill({ payment_no: "1042", payment_date: "2026-11-20" }), bill({ invoice_no: "INT-04", entry_date: "2026-04-05" })];
    const r = carryCostTypes(old, next, ledgerKey);
    expect(r.kept).toBe(1);
    expect(r.rows[0].cost_type).toBe("not_job_cost");
    expect(r.rows[1].cost_type).toBeUndefined();
  });

  it("doesn't move a twin bill that kept its category's type", () => {
    const old = [bill({ cost_type: "not_job_cost", payment_no: "1" }), bill({ cost_type: null, payment_no: "2" })];
    const r = carryCostTypes(old, [bill({ payment_no: "1" }), bill({ payment_no: "2" })], ledgerKey);
    expect(r).toMatchObject({ kept: 0, unsure: 2 });
    expect(r.rows.every((x) => x.cost_type === undefined)).toBe(true);
  });

  it("leaves bills it can't tell apart on their category's type", () => {
    const old = [bill({ cost_type: "not_job_cost" }), bill({ cost_type: "interest" })];
    const r = carryCostTypes(old, [bill({}), bill({})], ledgerKey);
    expect(r).toMatchObject({ kept: 0, unsure: 2 });
    expect(r.rows.every((x) => x.cost_type === undefined)).toBe(true);
  });

  it("keeps a type picked on a job cost report category", () => {
    const r = carryCostTypes([{ category: "After move-in ", cost_type: "hard" }], [{ category: "after move-in", amount: 5 }], snapshotKey);
    expect(r.rows[0].cost_type).toBe("hard");
  });
});

describe("in the database", () => {
  let asAdmin: typeof import("@/lib/local/db").asAdmin;
  let asUser: typeof import("@/lib/local/db").asUser;
  let crew = "";
  let client = "";
  let pending = "";
  let job = "";
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) =>
    (await asAdmin((db) => db.query<T>(sql, args))).rows;
  const user = async (email: string, role: string) => {
    const [u] = await q<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]);
    await q("update public.profiles set role = $2 where id = $1", [u.id, role]);
    return u.id;
  };

  beforeAll(async () => {
    ({ asAdmin, asUser } = await import("@/lib/local/db"));
    await user("owner@example.com", "owner");
    crew = await user("crew@example.com", "crew");
    client = await user("client@example.com", "client");
    pending = await user("someone@example.com", "pending");
    [{ id: job }] = await q<{ id: string }>("insert into public.projects (name, status) values ('Bayview Fourplex', 'done') returning id");
    for (const l of LINES) {
      await q(
        "insert into public.budget_lines (id, project_id, name, category, sort, budgeted_cost, committed_cost, price, source) values (gen_random_uuid(), $1, $2, $3, $4, $5, 0, 0, 'manual')",
        [job, l.name, l.category, l.sort, l.budgeted_cost],
      );
    }
    for (const c of COSTS) {
      await q("insert into public.cost_entries (project_id, category, cost_type, amount) values ($1, $2, $3, $4)", [job, c.category, c.cost_type, c.amount]);
    }
  }, 60000);

  it("agrees with the app on which costs count", async () => {
    const samples: [string | null, string | null][] = [
      ["After move-in", null], ["  after MOVE-IN repairs", null], ["After move-in", "hard"], ["Loan Interest", "not_job_cost"],
      ["Loan Interest", null], [null, null], ["", null], ["Framing", "soft"], [null, "not_job_cost"], ["\tAfter move-in", null],
      ["\n  After move-in", null], ["\uFEFFAfter move-in", null], ["\u00A0After move-in", null],
    ];
    for (const [category, type] of samples) {
      const [{ ok }] = await q<{ ok: boolean }>("select public.cost_counts($1, $2) as ok", [category, type]);
      expect(ok, `${category} / ${type}`).toBe(countsAsJobCost({ category, cost_type: type }));
    }
  });

  it("adds up project_totals the same as the Budget page", async () => {
    const [t] = await asUser(crew, (tx) => tx.query<{ budgeted: string; spent: string }>("select budgeted, spent from public.project_totals where project_id = $1", [job])).then((r) => r.rows);
    expect(Number(t.spent)).toBe(4650);
    expect(Number(t.budgeted)).toBe(5000);
  });

  it("only takes the cost types the app knows", async () => {
    await expect(q("update public.cost_entries set cost_type = 'rental' where project_id = $1", [job])).rejects.toThrow(/check/);
    for (const t of COST_TYPES) await q("update public.cost_entries set cost_type = $2 where project_id = $1 and category = 'Engineering'", [job, t]);
    await q("update public.cost_entries set cost_type = null where project_id = $1 and category = 'Engineering'", [job]);
  });

  it("lets staff move a cost, and nobody else see or move one", async () => {
    const [{ id }] = await q<{ id: string }>("select id from public.cost_entries where project_id = $1 and category = 'Concrete'", [job]);
    await asUser(crew, (tx) => tx.query("update public.cost_entries set cost_type = 'not_job_cost' where id = $1", [id]));
    expect((await q<{ cost_type: string }>("select cost_type from public.cost_entries where id = $1", [id]))[0].cost_type).toBe("not_job_cost");
    for (const who of [client, pending]) {
      const seen = await asUser(who, (tx) => tx.query("select id from public.cost_entries"));
      expect(seen.rows).toHaveLength(0);
      const moved = await asUser(who, (tx) => tx.query("update public.cost_entries set cost_type = null where id = $1 returning id", [id]));
      expect(moved.rows).toHaveLength(0);
      expect((await asUser(who, (tx) => tx.query("select * from public.project_totals"))).rows).toHaveLength(0);
    }
    expect((await q<{ cost_type: string }>("select cost_type from public.cost_entries where id = $1", [id]))[0].cost_type).toBe("not_job_cost");
    await q("update public.cost_entries set cost_type = null where id = $1", [id]);
  });
});
