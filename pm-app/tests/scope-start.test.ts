import { beforeAll, describe, expect, it, vi } from "vitest";
import { cleanLines, contractScope, isPlanLine, readScopeText, startingScope, writeScopeText, type EarlierPackage } from "@/lib/scope-start";
import { scopePdf } from "@/lib/scope-pdf";
import { buildScopeMap } from "@/lib/scope-map";
import { firstScope } from "@/lib/trades";
import { asAdmin } from "@/lib/local/db";
import { emailInvites } from "@/lib/sub-emails";

const pack = (o: Partial<EarlierPackage> & { lines?: string[] }): EarlierPackage => ({
  trade: "Framing", title: "Framing labor", status: "bidding", job: "Lakeside", description: null, items: (o.lines ?? []).map((label) => ({ label, is_alternate: false })), ...o,
});
const old = ["Permits and inspections for this trade", "All materials", "Cleanup and haul-off of your debris", "Equipment and lifts", "One-year warranty", "Stairs"];

describe("the scope's text", () => {
  it("keeps notes and what we provide apart, and survives a round trip", () => {
    const text = writeScopeText("Start in May.\r\nCall first.", ["Lumber", "- Dumpster on site", "", "lumber"]);
    expect(text).toBe("Start in May.\nCall first.\n\nWe provide:\n- Lumber\n- Dumpster on site");
    expect(readScopeText(text)).toEqual({ notes: "Start in May.\nCall first.", provided: ["Lumber", "Dumpster on site"] });
    expect(readScopeText("We provide:\n- Lifts\n\nAdded later")).toEqual({ notes: "Added later", provided: ["Lifts"] });
    expect(readScopeText("Framing. materials provided")).toEqual({ notes: "Framing. materials provided", provided: [] });
    expect(writeScopeText(" ", [])).toBeNull();
  });
  it("cleans typed and pasted lines without eating a line that starts with a number or a minus sign inside", () => {
    expect(cleanLines(["- Stairs\n• Blocking", "  ", "2x6 walls", "stairs"])).toEqual(["Stairs", "Blocking", "2x6 walls"]);
  });
  it("gives a typed-in bid's contract the lines nobody answered", () => {
    expect(contractScope("We provide:\n- Lumber", ["Stairs"])).toBe("We provide:\n- Lumber\n\nThe work:\n- Stairs");
    expect(contractScope(null, [])).toBeNull();
  });
});

describe("what a new package starts from", () => {
  it("uses the last scope that went out for the trade, over newer drafts, with what we provide", () => {
    const s = startingScope("framing", [
      pack({ job: "New draft", status: "draft", lines: ["Only a draft"] }),
      pack({ job: "Ridgeline", description: "Just for this job\n\nWe provide:\n- Lumber", lines: ["Stairs", "12 doors (A2.01)"] }),
      pack({ job: "Oldest", lines: ["Blocking"] }),
    ]);
    expect(s).toEqual({ lines: ["Stairs"], alternates: [], provided: ["Lumber"], from: "Ridgeline" });
  });
  it("skips other trades, untouched packages and the list the app used to fill in", () => {
    const none = { lines: firstScope("Framing"), alternates: [], provided: [], from: null };
    expect(startingScope("Framing", [pack({ trade: "Roofing", lines: ["Shingles"] }), pack({ lines: firstScope("Framing") }), pack({ lines: old })])).toEqual(none);
    expect(startingScope("Framing", [pack({ status: "draft", job: "Draft job", lines: ["Mine"] })]).from).toBe("Draft job");
  });
  it("knows a plan line from an ordinary one", () => {
    for (const l of ["12 doors (A2.01)", "Beams: 3, counted, please confirm (S1.1, S002)", "Windows (A2.01 (file 2))", "Slab (p3)"]) expect(isPlanLine(l), l).toBe(true);
    for (const l of ["Wall batts (R-21)", "Wall batts (R21)", "Fixtures (supply)", "Studs (2x6)", "Stairs"]) expect(isPlanLine(l), l).toBe(false);
  });
});

it("doesn't call each sub's own permits a double, however it's worded", () => {
  const rows = buildScopeMap({
    packages: ["a", "b"].map((id) => ({ id, title: id, trade: id, status: "awarded" })),
    items: ["a", "b"].map((s) => ({ id: `i${s}`, scope_id: s, label: "Get your own permits", is_alternate: false })),
    awards: ["a", "b"].map((s) => ({ scope_id: s, sub_id: s, sub: s, bid_id: s })),
    answers: ["a", "b"].map((s) => ({ bid_id: s, item_id: `i${s}`, answer: "in" as const, amount: null })),
    overrides: [],
  });
  expect(rows.map((r) => r.state)).toEqual(["owned", "owned"]);
});

it("prints the scope with the lines, what we provide, the notes and the plan names", () => {
  const pdf = scopePdf({
    title: "Framing labor", bidDue: "2027-03-01", description: "Start in May.\n\nWe provide:\n- Lumber", items: [{ label: "Stairs", is_alternate: false }, { label: "2x6 walls", is_alternate: true }],
    job: { name: "Example Shop", address: "1 Main St" }, company: { name: "Example Builders", phone: null, email: null }, plans: ["plans.pdf"],
  }).toString("latin1");
  expect(pdf.startsWith("%PDF")).toBe(true);
  const at = ["Example Shop, 1 Main St", "Mar 1, 2027", "- Stairs", "We provide", "- Lumber", "- 2x6 walls", "Start in May.", "- plans.pdf"].map((t) => pdf.indexOf(t));
  expect(at.every((n, i) => n > (at[i - 1] ?? 0)), at.join()).toBe(true);
});

describe("sending twice", () => {
  const one = async <T,>(sql: string, p: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, p))).rows[0];
  let scope = "", sub = "";
  beforeAll(async () => {
    vi.stubEnv("PM_LOCAL", "1");
    vi.stubEnv("PM_LOCAL_DATA_DIR", "memory");
    const job = (await one<{ id: string }>("insert into public.projects (name) values ('Example Shop') returning id")).id;
    sub = (await one<{ id: string }>("insert into public.subs (name, trade, email) values ('Example Framing', 'Framing', 'framer@example.com') returning id")).id;
    scope = (await one<{ id: string }>("insert into public.scopes (project_id, title, trade, status) values ($1, 'Framing labor', 'Framing', 'bidding') returning id", [job])).id;
    await one("insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [scope, sub]);
  }, 60000);
  const mails = async () => (await asAdmin((db) => db.query<{ subject: string }>("select subject from public.email_log order by created_at"))).rows.map((r) => r.subject.slice(0, 20));

  it("emails a sub once per package unless it's asked for", async () => {
    await emailInvites([scope]);
    await emailInvites([scope]);
    expect(await mails()).toEqual(["Bid request: Framing"]);
    await emailInvites([scope], { subIds: [sub], resend: "updated" });
    expect(await mails()).toEqual(["Bid request: Framing", "Updated: Bid request"]);
  });
});
