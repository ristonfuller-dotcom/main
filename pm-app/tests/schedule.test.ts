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
