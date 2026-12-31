import { describe, expect, it } from "vitest";
import { finishOf, ownerBehind, ownerRows, stepsDone, subInName, type ShareRow, type StaffTask } from "@/lib/owner-schedule";
import { contractFinish } from "@/lib/owner-portal";

const task = (id: string, o: Partial<StaffTask> = {}): StaffTask => ({ id, name: id, start_date: "2027-03-01", end_date: "2027-03-10", status: "not_started", sub_id: null, ...o });
const share = (task_id: string, o: Partial<ShareRow> = {}): ShareRow => ({
  task_id, shown: true, owner_name: null, shared_name: task_id, shared_start: "2027-03-01", shared_end: "2027-03-10", shared_at: "2027-01-01T00:00:00Z", ...o,
});

describe("the owner's schedule, staff side", () => {
  it("says nothing is behind until the owner has been sent a schedule", () => {
    expect(ownerBehind(ownerRows([task("a")], [], "2027-01-01"))).toEqual({ shared: false, count: 0 });
    expect(ownerBehind(ownerRows([task("a")], [share("a")], "2027-01-01"))).toEqual({ shared: true, count: 0 });
  });

  it("counts moved, renamed and new tasks, but not hidden or finished ones", () => {
    const rows = ownerRows(
      [task("a", { end_date: "2027-03-12" }), task("b", { name: "B2" }), task("new"), task("hid", { end_date: "2027-04-01" }), task("fin", { status: "done", end_date: "2027-03-20" })],
      [share("a"), share("b"), share("hid", { shown: false, shared_at: null, shared_name: null }), share("fin")],
      "2027-01-01",
    );
    expect(ownerBehind(rows)).toEqual({ shared: true, count: 3 });
    expect(rows.find((r) => r.task.id === "hid")!.shown).toBe(false);
  });

  it("flags a date the owner sees that has gone by", () => {
    const at = (t: StaffTask, today: string) => ownerRows([t], [share("a")], today)[0].passed;
    expect(at(task("a"), "2027-03-01")).toBe(false);
    expect(at(task("a"), "2027-03-02")).toBe(true); // should have started
    expect(at(task("a", { status: "in_progress" }), "2027-03-10")).toBe(false);
    expect(at(task("a", { status: "in_progress" }), "2027-03-11")).toBe(true);
    expect(at(task("a", { status: "done" }), "2027-05-01")).toBe(false);
  });

  it("spots a sub's name in what the owner would read, without crying wolf on trade words", () => {
    const subs = ["Viking Ironworks", "Alaska Electric LLC", "Pinnacle Countertops"];
    expect(subInName("Viking steel", subs)).toBe("Viking Ironworks");
    expect(subInName("Alaska Electric LLC rough-in", subs)).toBe("Alaska Electric LLC");
    expect(subInName("Electric rough-in", subs)).toBeNull();
    expect(subInName("Countertops", subs)).toBeNull();
  });

  it("counts steps and finds the finish", () => {
    expect(stepsDone([])).toBeNull();
    expect(stepsDone([{ state: "done" }, { state: "now" }, { state: "next" }])).toEqual({ done: 1, total: 3 });
    expect(finishOf([task("a"), task("b", { end_date: "2027-05-01" }), task("c", { start_date: null, end_date: null })])).toBe("2027-05-01");
  });

  it("moves the contract finish by approved change order days only", () => {
    const cos = [{ days_change: 5, status: "approved" as const }, { days_change: 9, status: "sent" as const }];
    expect(contractFinish("2027-02-26", cos)).toBe("2027-03-03");
    expect(contractFinish(null, cos)).toBeNull();
  });
});
