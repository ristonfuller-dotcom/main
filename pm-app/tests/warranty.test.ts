// The one-year warranty: its dates, the Today reminder, who sees a repair, and the sub's email.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";

const { asAdmin, asUser } = await import("@/lib/local/db");
const { buyerGap, endingSoon, reportedAfter, saleEnd, warrantyEnd, warrantyStatus } = await import("@/lib/warranty");
const { needsAttention } = await import("@/lib/today");
const { emailWarrantyRepairs } = await import("@/lib/sub-emails");
const { TOOLS } = await import("@/lib/mcp/tools");

const sql = async <T = Record<string, unknown>>(q: string, p: unknown[] = []) => (await asAdmin((db) => db.query<T>(q, p))).rows;
const id = async (q: string, p: unknown[] = []) => (await sql<{ id: string }>(`${q} returning id`, p))[0].id;

describe("warranty dates", () => {
  const sale = (closed_on: string, ends_on: string | null = null) => ({ closed_on, ends_on });
  it("ends on the same date a year later, unless another end is typed", () => {
    expect(warrantyEnd("2026-06-01")).toBe("2027-06-01");
    expect(warrantyEnd("2028-02-29")).toBe("2029-02-28");
    expect(warrantyEnd("2026-06-01", "2028-06-01")).toBe("2028-06-01");
    expect(warrantyEnd(null, "2028-06-01")).toBeNull();
    expect(saleEnd(sale("2026-09-01"))).toBe("2027-09-01");
  });
  it("says where it stands, last day included", () => {
    expect(warrantyStatus(null, null, "2027-01-01").state).toBe("unset");
    expect(warrantyStatus("2027-02-01", "2028-02-01", "2027-01-01").state).toBe("ahead");
    expect(warrantyStatus("2026-06-01", "2027-06-01", "2027-05-31")).toEqual({ state: "on", text: "Ends Jun 1, 2027 (1 day left)" });
    expect(warrantyStatus("2026-06-01", "2027-06-01", "2027-06-01").state).toBe("on");
    expect(warrantyStatus("2026-06-01", "2027-06-01", "2027-06-02").state).toBe("over");
  });
  it("shows when the subs' year runs out before the buyer's", () => {
    expect(buyerGap("2027-06-01", sale("2026-07-01"))).toContain("ends Jun 1, 2027, 30 days before");
    expect(buyerGap("2027-06-01", sale("2026-06-01"))).toBeNull();
    expect(buyerGap("2027-06-01", sale("2026-07-01", "2027-06-01"))).toBeNull();
    expect(buyerGap(null, sale("2026-07-01"))).toBeNull();
  });
  it("says which year a repair came after", () => {
    expect(reportedAfter("2027-06-01", "2027-06-01")).toBeNull();
    expect(reportedAfter("2027-06-02", "2027-06-01")).toBe("After the subs' year");
    expect(reportedAfter("2027-06-02", "2027-06-01", sale("2026-07-01"))).toBe("After the subs' year");
    expect(reportedAfter("2027-07-02", "2027-06-01", sale("2026-07-01"))).toBe("After the buyer's year");
    expect(reportedAfter(null, "2027-06-01")).toBeNull();
    expect(reportedAfter("2030-01-01", null)).toBeNull();
  });
});

describe("Today", () => {
  const jobs = [
    { id: "a", name: "Birch", warranty_start: "2026-01-20" },
    { id: "b", name: "Cedar", warranty_start: "2025-06-01", warranty_end: "2027-01-05" },
    { id: "c", name: "Over", warranty_start: "2025-01-01" },
    { id: "d", name: "Far", warranty_start: "2026-09-01" },
    { id: "e", name: "None", warranty_start: null },
  ];
  it("picks the buildings in their last 30 days, soonest first", () => {
    expect(endingSoon(jobs, "2027-01-01", "2027-01-31").map((j) => j.name)).toEqual(["Cedar", "Birch"]);
  });
  it("keeps late repairs apart from the punch list", () => {
    const needs = needsAttention({
      today: "2027-01-01", in3: "2027-01-04", in30: "2027-01-31", clientsOn: false, jobName: new Map(), subName: new Map(),
      warranties: jobs, subsLate: [{ project_id: "p", kind: "punch" }, { project_id: "w", kind: "warranty" }],
    });
    expect(needs.map((n) => n.href)).toEqual(["/projects/p/todos", "/projects/w/warranty", "/projects/b/warranty", "/projects/a/warranty"]);
    expect(needs[2].text).toContain("Jan 5, 2027");
  });
});

describe("repairs", () => {
  let owner = "", job = "", sub = "", subUser = "", otherUser = "", client = "", repair = "";
  const person = async (email: string, role: string, extra = "", p: unknown[] = []) => {
    const u = await id("insert into auth.users (email) values ($1)", [email]);
    await sql(`update public.profiles set role = '${role}'${extra} where id = $1`, [u, ...p]);
    return u;
  };
  beforeAll(async () => {
    owner = await person("owner@example.com", "owner");
    const c = await id("insert into public.clients (name) values ('Pat Client')");
    job = await id("insert into public.projects (name, status, warranty_start, client_id) values ('Birch Fourplex', 'done', '2026-06-01', $1)", [c]);
    sub = await id("insert into public.subs (name, email) values ('Arctic Plumbing', 'arctic@example.com')");
    const other = await id("insert into public.subs (name, email) values ('North Roofing', 'north@example.com')");
    subUser = await person("arctic@example.com", "sub", ", sub_id = $2", [sub]);
    otherUser = await person("north@example.com", "sub", ", sub_id = $2", [other]);
    client = await person("pat@example.com", "client", ", client_id = $2", [c]);
    repair = await id("insert into public.todos (project_id, kind, title, location, assigned_sub_id, reported_on, due_date) values ($1, 'warranty', 'Faucet drips', 'Unit 2', $2, '2026-12-01', '2027-01-08')", [job, sub]);
  }, 60000);

  const seen = async (user: string) => (await asUser(user, (tx) => tx.query("select id from public.todos where kind = 'warranty'"))).rows.length;

  it("shows a repair to its sub only, who can mark it done", async () => {
    expect([await seen(owner), await seen(subUser), await seen(otherUser), await seen(client)]).toEqual([1, 1, 0, 0]);
    await expect(asUser(otherUser, (tx) => tx.query("select public.sub_set_todo_done($1, true)", [repair]))).rejects.toThrow(/not found/i);
    await asUser(subUser, (tx) => tx.query("select public.sub_set_todo_done($1, true)", [repair]));
    expect((await sql<{ done_by_name: string }>("select done_by_name from public.todos where id = $1", [repair]))[0].done_by_name).toBe("Arctic Plumbing");
    await sql("update public.todos set done_at = null where id = $1", [repair]);
  });

  it("keeps buyers to staff, and only staff change the dates", async () => {
    await asUser(owner, (tx) => tx.query("insert into public.warranty_sales (project_id, unit, buyer, closed_on) values ($1, 'Unit 2', 'Lee Buyer', '2026-09-01')", [job]));
    const read = async (u: string) => (await asUser(u, (tx) => tx.query("select id from public.warranty_sales"))).rows.length;
    expect([await read(owner), await read(subUser), await read(client)]).toEqual([1, 0, 0]);
    await asUser(client, (tx) => tx.query("update public.projects set warranty_start = '2030-01-01' where id = $1", [job])).catch(() => {});
    expect((await sql<{ d: string }>("select warranty_start::text as d from public.projects where id = $1", [job]))[0].d).toBe("2026-06-01");
  });

  it("sends one email for the whole list", async () => {
    const two = await id("insert into public.todos (project_id, kind, title, assigned_sub_id) values ($1, 'warranty', 'Slow drain', $2)", [job, sub]);
    await emailWarrantyRepairs([repair, two]);
    const mail = await sql<{ subject: string; body: string }>("select subject, body from public.email_log where kind = 'warranty'");
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("Warranty repairs at Birch Fourplex");
    expect(mail[0].body).toContain("- Faucet drips (Unit 2), please fix by Fri, Jan 8\n- Slow drain\n");
  });

  it("sends nothing for repairs that are ours", async () => {
    const ours = await id("insert into public.todos (project_id, kind, title) values ($1, 'warranty', 'Paint touch up')", [job]);
    expect(await emailWarrantyRepairs([ours])).toBe("skipped");
  });

  it("tells the Claude connector when the warranty ends", async () => {
    const out = (await TOOLS.find((t) => t.name === "get_job")!.run({ job: "Birch" }, { userId: owner, origin: "https://jobs.example.com", who: "Owner" } as never)) as { job: Record<string, unknown>; buyer_warranties: unknown[]; open_items: { kind: string }[] };
    expect(out.job).toMatchObject({ sub_warranty_start: "2026-06-01", sub_warranty_ends: "2027-06-01" });
    expect(out.buyer_warranties).toEqual([{ unit: "Unit 2", buyer: "Lee Buyer", closed_on: "2026-09-01", ends: "2027-09-01" }]);
    expect(out.open_items.some((t) => t.kind === "warranty")).toBe(true);
  });
});
