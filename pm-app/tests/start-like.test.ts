import { describe, expect, it } from "vitest";
import { planSchedule, scaleBudget, taskDays, type PastTask } from "@/lib/start-like";

const task = (p: Partial<PastTask> & { id: string }): PastTask => ({
  name: p.id,
  start_date: null,
  end_date: null,
  actual_start: null,
  actual_finish: null,
  planned_days: null,
  after_task_id: null,
  sub_id: null,
  sort: 0,
  ...p,
});

describe("taskDays", () => {
  it("uses what the task really took when it was recorded", () => {
    expect(taskDays(task({ id: "a", start_date: "2026-05-01", end_date: "2026-05-10", actual_start: "2026-05-01", actual_finish: "2026-05-20" }))).toEqual({ days: 20, from: "actual" });
  });
  it("falls back to the planned dates, then the planned length, then 1 day", () => {
    expect(taskDays(task({ id: "a", start_date: "2026-05-01", end_date: "2026-05-10" }))).toEqual({ days: 10, from: "planned" });
    expect(taskDays(task({ id: "a", planned_days: 7 }))).toEqual({ days: 7, from: "planned" });
    expect(taskDays(task({ id: "a" }))).toEqual({ days: 1, from: "guess" });
  });
  it("ignores a finish recorded before the start", () => {
    expect(taskDays(task({ id: "a", start_date: "2026-05-01", end_date: "2026-05-03", actual_start: "2026-05-05", actual_finish: "2026-05-02" }))).toEqual({ days: 3, from: "planned" });
  });
});

describe("planSchedule", () => {
  const past = [
    task({ id: "found", sort: 1, start_date: "2026-04-01", end_date: "2026-04-10", actual_start: "2026-04-01", actual_finish: "2026-04-14", sub_id: "s1" }),
    task({ id: "frame", sort: 2, start_date: "2026-04-11", end_date: "2026-05-10", after_task_id: "found" }),
    task({ id: "windows", sort: 0, start_date: "2026-04-21", end_date: "2026-04-21" }), // ordered 20 days in, waits on nothing
    task({ id: "mea", sort: 3, planned_days: 5 }), // never got dates
    task({ id: "power", sort: 4, planned_days: 2, after_task_id: "mea" }),
  ];

  it("lays tasks out from the new start date using the days they really took", () => {
    const out = planSchedule(past, "2027-05-03");
    const by = new Map(out.map((t) => [t.key, t]));
    expect(by.get("found")).toMatchObject({ start_date: "2027-05-03", end_date: "2027-05-16", planned_days: 14, sub_id: "s1" });
    // Starts the day after foundation really ends in the new plan, keeps its link.
    expect(by.get("frame")).toMatchObject({ start_date: "2027-05-17", end_date: "2027-06-15", after_key: "found" });
    // Same 20-day offset from the first task.
    expect(by.get("windows")).toMatchObject({ start_date: "2027-05-23", end_date: "2027-05-23" });
    // Undated last time: stays undated, with its length, and so does what waits on it.
    expect(by.get("mea")).toMatchObject({ start_date: null, end_date: null, planned_days: 5 });
    expect(by.get("power")).toMatchObject({ start_date: null, after_key: "mea", planned_days: 2 });
  });

  it("puts every task before the tasks that wait on it", () => {
    const shuffled = [past[4], past[1], past[3], past[0], past[2]];
    const out = planSchedule(shuffled, null);
    const pos = new Map(out.map((t, i) => [t.key, i]));
    for (const t of out) if (t.after_key) expect(pos.get(t.after_key)!).toBeLessThan(pos.get(t.key)!);
    expect(out).toHaveLength(5);
  });

  it("without a start date, every task is not scheduled yet", () => {
    expect(planSchedule(past, null).every((t) => t.start_date === null && t.end_date === null)).toBe(true);
  });

  it("doesn't hang on a loop in old data", () => {
    const loop = [task({ id: "a", after_task_id: "b" }), task({ id: "b", after_task_id: "a" })];
    expect(planSchedule(loop, "2027-01-01")).toHaveLength(2);
  });

  it("drops a link to a task that isn't in the list", () => {
    expect(planSchedule([task({ id: "a", after_task_id: "gone", start_date: "2026-01-01", end_date: "2026-01-02" })], "2027-01-01")[0]).toMatchObject({
      after_key: null,
      start_date: "2027-01-01",
      end_date: "2027-01-02",
    });
  });
});

describe("scaleBudget", () => {
  const rows = [
    { label: "Framing", category: "Framing", budget: 0, actual: 300_000 },
    { label: "Concrete", category: "Concrete", budget: 200_000, actual: 150_000 },
    { label: "Temp Heat & Fuel", category: "Temp Heat & Fuel", budget: 0, actual: 20_000 },
    { label: "Land & Closing", category: "Land & Closing", budget: 0, actual: 400_000 },
    { label: "Loan Interest", category: "Loan Interest", budget: 0, actual: 90_000 },
    { label: "Uncategorized", category: null, budget: 0, actual: 5_000 },
  ];
  const groups = ["hard", "soft", "site_running"] as const;

  it("scales construction and site running costs by square feet and leaves land and loan out", () => {
    const r = scaleBudget(rows, { finished: true, pastSf: 16_000, newSf: 8_000, groups: [...groups] });
    expect(r.scaled).toBe(true);
    expect(r.factor).toBe(0.5);
    expect(r.lines.map((l) => [l.category, l.amount])).toEqual([
      ["Framing", 150_000],
      ["Concrete", 75_000],
      ["Temp Heat & Fuel", 10_000],
    ]);
  });

  it("on a job still running, uses the larger of budget and spent", () => {
    const r = scaleBudget(rows, { finished: false, pastSf: 16_000, newSf: 16_000, groups: ["hard"] });
    expect(r.lines.find((l) => l.category === "Concrete")!.amount).toBe(200_000);
  });

  it("copies amounts as they are when either job has no square feet", () => {
    const r = scaleBudget(rows, { finished: true, pastSf: null, newSf: 8_000, groups: ["land"] });
    expect(r).toMatchObject({ scaled: false, factor: 1 });
    expect(r.lines).toEqual([{ category: "Land & Closing", group: "land", past: 400_000, amount: 400_000 }]);
  });

  it("joins rows with the same category and skips empty ones", () => {
    const r = scaleBudget(
      [
        { label: "Drywall", category: "Drywall", budget: 0, actual: 100 },
        { label: "drywall", category: "drywall", budget: 0, actual: 50 },
        { label: "Paint", category: "Paint", budget: 0, actual: 0 },
      ],
      { finished: true, pastSf: 1, newSf: 1, groups: ["hard"] },
    );
    expect(r.lines).toEqual([{ category: "Drywall", group: "hard", past: 150, amount: 150 }]);
  });

  it("copies only the parts of a category in the picked types, never Not job cost", () => {
    const r = scaleBudget(
      [
        { label: "Loan Interest", category: "Loan Interest", budget: 0, actual: 5000, spentByType: { interest: 4000, not_job_cost: 1000 } },
        { label: "Framing", category: "Framing", budget: 0, actual: 1000, spentByType: { hard: 900, soft: 100 } },
        { label: "After move-in", category: "After move-in", budget: 0, actual: 700 },
        // Moved back to hard, but a new After move-in line would be left out, so not copied.
        { label: "After move-in", category: "After move-in", budget: 0, actual: 500, spentByType: { hard: 500 } },
      ],
      { finished: true, pastSf: 1, newSf: 1, groups: ["hard", "interest", "not_job_cost"] },
    );
    expect(r.lines).toEqual([
      { category: "Loan Interest", group: "interest", past: 4000, amount: 4000 },
      { category: "Framing", group: "hard", past: 900, amount: 900 },
    ]);
  });
});
