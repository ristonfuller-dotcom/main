// "Needs you" on the Today page: what's waiting on the office.
import { describe, expect, it } from "vitest";
import { jobsOnToday, lateTaskNeeds, needsAttention, type NeedsInput } from "@/lib/today";

const base: NeedsInput = {
  today: "2026-12-19",
  in3: "2026-12-22",
  in30: "2027-01-18",
  clientsOn: false,
  jobName: new Map([["j", "Duplex"]]),
  subName: new Map([["s", "North Plumbing"]]),
  subsLate: [],
};

describe("needsAttention", () => {
  it("splits approved bills into ready to pay and held by the pay checklist", () => {
    const needs = needsAttention({
      ...base,
      subInvoices: [
        { id: "a", amount: 1000, status: "submitted" },
        { id: "b", amount: 15000, status: "approved" },
        { id: "c", amount: 5000, status: "approved" },
      ],
      notReadyToPay: new Set(["c"]),
    });
    expect(needs.map((n) => n.text)).toEqual([
      "1 sub invoice to approve ($1,000.00)",
      "1 approved invoice to pay ($15,000.00)",
      "1 approved invoice ($5,000.00) can't be paid yet: waiting on the sub (lien waiver, paperwork or contract)",
    ]);
  });

  it("treats every approved bill as ready when the checklist isn't known (Claude connector)", () => {
    const needs = needsAttention({ ...base, subInvoices: [{ id: "b", amount: 15000, status: "approved" }, { id: "c", amount: 5000, status: "approved" }] });
    expect(needs.map((n) => n.text)).toEqual(["2 approved invoices to pay ($20,000.00)"]);
  });

  it("flags contracts that haven't gone to the sub", () => {
    const needs = needsAttention({ ...base, contracts: [{ id: "k", sub_id: "s", project_id: "j", title: "Plumbing", sent_at: null }] });
    expect(needs[0].text).toMatch(/^Contract for North Plumbing \(Plumbing\) not sent yet/);
    expect(needs[0].href).toBe("/projects/j/contracts/k");
  });
});

describe("jobsOnToday", () => {
  const jobs = ["lead", "bidding", "signed", "active", "punch_list", "done", "lost"].map((status) => ({ id: status, status }));
  it("shows jobs ready to build, building and on punch", () => {
    expect(jobsOnToday(jobs, new Set()).map((j) => j.id)).toEqual(["signed", "active", "punch_list"]);
  });
  it("shows a job still marked Getting bids once it has a contract or money spent, never a finished one", () => {
    expect(jobsOnToday(jobs, new Set(["bidding", "done", "lost"])).map((j) => j.id)).toEqual(["bidding", "signed", "active", "punch_list"]);
  });
});

describe("lateTaskNeeds", () => {
  it("gives one line per job", () => {
    const names = new Map([["a", "Duplex"], ["b", "Shop"]]);
    const t = (project_id: string, name: string) => ({ project_id, name, end_date: "2026-12-10" });
    expect(lateTaskNeeds([t("a", "Roof"), t("b", "Paint"), t("a", "Siding")], names)).toEqual([
      { text: "Duplex: 2 schedule tasks are late", href: "/projects/a/schedule", tone: "bad" },
      { text: "Shop: Paint is late, was due Dec 10, 2026", href: "/projects/b/schedule", tone: "bad" },
    ]);
    expect(lateTaskNeeds([], names)).toEqual([]);
  });
});
