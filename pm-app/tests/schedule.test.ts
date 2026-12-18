import { describe, expect, it } from "vitest";
import { jobProgress } from "@/lib/schedule";

describe("job progress", () => {
  it("weights each task by its length in days", () => {
    // 10-day task half done, 2-day task done: (10*50 + 2*100) / 12 = 58%
    expect(jobProgress([
      { start_date: "2026-12-01", end_date: "2026-12-10", percent_complete: 50 },
      { start_date: "2026-12-11", end_date: "2026-12-12", percent_complete: 0, status: "done" },
    ])).toBe(58);
    expect(jobProgress([])).toBeNull();
  });
});

describe("tasks with no dates yet", () => {
  it("count for their planned days in job progress", async () => {
    const { jobProgress } = await import("@/lib/schedule");
    expect(jobProgress([
      { start_date: "2027-01-01", end_date: "2027-01-02", percent_complete: 100, status: "done" },
      { start_date: null, end_date: null, planned_days: 2, percent_complete: 0 },
    ])).toBe(50);
  });
  it("stay off the calendar", async () => {
    const { taskMarks } = await import("@/lib/calendar-marks");
    expect(taskMarks([{ name: "MEA install", start_date: null, end_date: null }])).toEqual([]);
  });
});

describe("critical path", () => {
  it("marks the chain that sets the finish date and gives the rest their slack", async () => {
    const { criticalPath } = await import("@/lib/schedule");
    const p = criticalPath([
      { id: "found", start_date: "2027-01-01", end_date: "2027-01-05" },
      { id: "frame", start_date: "2027-01-06", end_date: "2027-01-20", after_task_id: "found" },
      { id: "roof", start_date: "2027-01-21", end_date: "2027-01-25", after_task_id: "frame" },
      // Waits on framing, ends 5 days before the roof does.
      { id: "windows", start_date: "2027-01-21", end_date: "2027-01-22", after_task_id: "frame" },
      { id: "elec", start_date: "2027-01-10", end_date: "2027-01-15" },
      { id: "undated", start_date: null, end_date: null, after_task_id: "roof" },
    ]);
    expect(p.finish).toBe("2027-01-25");
    expect([...p.critical].sort()).toEqual(["found", "frame", "roof"]);
    expect(p.slack.get("windows")).toBe(3);
    expect(p.slack.get("elec")).toBe(10);
    expect(p.slack.has("undated")).toBe(false);
  });
  it("counts a gap before the next task as slack, and never marks done tasks critical", async () => {
    const { criticalPath } = await import("@/lib/schedule");
    const p = criticalPath([
      { id: "a", start_date: "2027-02-01", end_date: "2027-02-03", status: "done" },
      { id: "b", start_date: "2027-02-04", end_date: "2027-02-06", after_task_id: "a" },
      { id: "c", start_date: "2027-02-10", end_date: "2027-02-12", after_task_id: "b" },
    ]);
    expect(p.slack.get("a")).toBe(3);
    expect(p.slack.get("b")).toBe(3);
    expect([...p.critical]).toEqual(["c"]);
  });
  it("handles a job with no dated tasks", async () => {
    const { criticalPath } = await import("@/lib/schedule");
    expect(criticalPath([{ id: "x", start_date: null, end_date: null }]).finish).toBeNull();
  });
});

describe("estimated completion on Today", () => {
  it("uses the last end date on the schedule, and flags a finish past the target", async () => {
    const { estCompletion } = await import("@/lib/schedule");
    const tasks = [
      { start_date: "2027-01-01", end_date: "2027-01-10" },
      { start_date: "2027-01-05", end_date: "2027-02-20", status: "done" },
      { start_date: null, end_date: null, planned_days: 5 },
    ];
    expect(estCompletion(tasks, null)).toEqual({ date: "2027-02-20", from: "schedule", target: null, late: false });
    expect(estCompletion(tasks, "2027-02-01")).toEqual({ date: "2027-02-20", from: "schedule", target: "2027-02-01", late: true });
    expect(estCompletion(tasks, "2027-03-01")?.late).toBe(false);
  });

  it("falls back to the job's target finish, and shows nothing with neither", async () => {
    const { estCompletion } = await import("@/lib/schedule");
    expect(estCompletion([{ start_date: null, end_date: null }], "2027-04-15")).toEqual({ date: "2027-04-15", from: "target", target: "2027-04-15", late: false });
    expect(estCompletion([], null)).toBeNull();
    expect(estCompletion([], "")).toBeNull();
  });
});
