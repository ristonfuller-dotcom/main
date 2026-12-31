// Plan changes on a package that's out for bids: what counts as a change, who
// hears about it (once), who has opened it, and which prices are from before it.
import { beforeAll, describe, expect, it } from "vitest";

process.env.PM_LOCAL = "1";
process.env.PM_LOCAL_DATA_DIR = "memory";
process.env.PM_MAIL_TO_LOG = "1";

const { asAdmin, asUser } = await import("@/lib/local/db");
const { emailBidChanges } = await import("@/lib/sub-emails");
const { comparable, diffPackage, movesPrice, onOldPlans } = await import("@/lib/bid-changes");
type Snap = import("@/lib/bid-changes").BidSnapshot;

const base: Snap = {
  description: "Rough-in and finish. Water heaters included.",
  bid_due: "2027-01-08",
  items: [{ label: "Permits", alt: false }],
  files: [{ id: "a", name: "A1.pdf", job: false }, { id: "b", name: "Site.pdf", job: true }],
};

describe("what changed", () => {
  it("finds nothing when nothing changed, even if an edit was undone or only spacing moved", () => {
    expect(diffPackage(base, { ...base, description: " Rough-in and finish.\n Water heaters  included." })).toEqual([]);
  });
  it("tells a new version of a file from a new one and one taken off", () => {
    const now = { ...base, files: [{ id: "a2", name: "a1.PDF", job: false }, { id: "c", name: "M1.pdf", job: true }] };
    expect(diffPackage(base, now)).toEqual([
      { kind: "file_replaced", text: "New version: a1.PDF", doc_id: "a2" },
      { kind: "file_new", text: "New file: M1.pdf (whole job)", doc_id: "c" },
      { kind: "file_gone", text: "Taken off, don't use: Site.pdf" },
    ]);
  });
  it("names only the sentence and checklist item that changed", () => {
    const now = { ...base, description: "Rough-in and finish. Water heaters by owner.", items: [{ label: "permits", alt: false }, { label: "Gas piping", alt: false }] };
    expect(diffPackage(base, now).map((i) => i.text)).toEqual([
      "What's included now says: Water heaters by owner.",
      "What's included no longer says: Water heaters included.",
      "Added to the checklist: Gas piping",
    ]);
  });
  it("doesn't question prices when only the due date moved", () => {
    const items = diffPackage(base, { ...base, bid_due: "2027-01-12" });
    expect(items).toEqual([{ kind: "due", text: "Bids are now due Tue, Jan 12 (was Fri, Jan 8)" }]);
    expect(movesPrice(items)).toBe(false);
  });
  it("keeps old-plan prices out of the comparison once there's a newer one", () => {
    const old = { status: "submitted", change_no: 0 };
    const now = { status: "submitted", change_no: 1 };
    expect(onOldPlans(old, 1)).toBe(true);
    expect(onOldPlans({ ...old, status: "awarded" }, 1)).toBe(false);
    expect(comparable([old, now], 1)).toEqual([now]);
    expect(comparable([old], 1)).toEqual([old]);
  });
});

const q = async <T>(sql: string, args: unknown[] = []) => (await asAdmin((db) => db.query<T>(sql, args))).rows;
const as = async <T>(uid: string, sql: string, args: unknown[] = []) => (await asUser(uid, (tx) => tx.query<T>(sql, args))).rows;

describe("telling the bidders", () => {
  let staff = "", job = "", pkg = "", other = "";
  const sub: Record<string, string> = {}, user: Record<string, string> = {};
  const pending = async (scope = pkg) => {
    const [s] = await q<{ bid_told: Snap; change_no: number }>("select bid_told, change_no from public.scopes where id = $1", [scope]);
    const snaps = await as<{ scope_id: string; snapshot: Snap }>(staff, "select * from public.bid_snapshots($1)", [job]);
    const now = snaps.find((x) => x.scope_id === scope)!.snapshot;
    return { items: diffPackage(s.bid_told, now), now, no: s.change_no };
  };
  const send = async (scope = pkg, note: string | null = null) => {
    const p = await pending(scope);
    const [r] = await as<{ send_bid_change: string }>(staff, "select public.send_bid_change($1, $2, $3, $4, $5, $6)", [scope, p.no, p.now, JSON.stringify(p.items), movesPrice(p.items), note]);
    return { id: r.send_bid_change, ...p };
  };
  const doc = (name: string, scope: string | null) =>
    q("insert into public.documents (project_id, scope_id, doc_kind, file_name, content_type, size_bytes, storage_path) values ($1, $2, 'bid_doc', $3, 'application/pdf', 1, $3)", [job, scope, name]);
  const bidOf = async (name: string) =>
    (await q<{ change_no: number; amount: number; confirmed_at: string | null }>("select change_no, amount, confirmed_at from public.sub_bids where scope_id = $1 and sub_id = $2", [pkg, sub[name]]))[0];

  beforeAll(async () => {
    staff = (await q<{ id: string }>("insert into auth.users (email) values ('office@x.test') returning id"))[0].id;
    await q("update public.profiles set role = 'owner' where id = $1", [staff]);
    job = (await q<{ id: string }>("insert into public.projects (name, status) values ('Duplex', 'bidding') returning id"))[0].id;
    for (const n of ["acme", "busy", "done", "late", "nomail"]) {
      sub[n] = (await q<{ id: string }>("insert into public.subs (name, email) values ($1, $2) returning id", [n, n === "nomail" ? null : `${n}@x.test`]))[0].id;
      if (n !== "nomail") user[n] = (await q<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${n}@x.test`]))[0].id;
    }
    const mk = async (t: string) => (await as<{ id: string }>(staff, "insert into public.scopes (project_id, title, description) values ($1, $2, 'Per plans.') returning id", [job, t]))[0].id;
    pkg = await mk("Plumbing");
    other = await mk("Heating");
    for (const n of ["acme", "busy", "done", "nomail"]) await as(staff, "insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [pkg, sub[n]]);
    await as(staff, "insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [other, sub.acme]);
    await doc("A1.pdf", pkg);
    await as(staff, "update public.scopes set status = 'bidding' where project_id = $1", [job]);
    await as(user.busy, "select public.sub_bid_intent($1, 'wont_bid')", [pkg]);
    await as(user.done, "select public.submit_bid($1, 1000, null, null, 0)", [pkg]);
  }, 60000);

  it("starts with nothing to tell, then notices a plan added for the whole job", async () => {
    expect((await pending()).items).toEqual([]);
    await doc("Rev2.pdf", null);
    expect((await pending()).items.map((i) => i.text)).toEqual(["New file: Rev2.pdf (whole job)"]);
    expect((await pending(other)).items).toHaveLength(1);
  });

  it("sends one notice to everyone still in it, and a second press does nothing", async () => {
    const a = await send(pkg, "Island moved");
    const b = await send(other, "Island moved");
    expect((await pending()).items).toEqual([]);
    await expect(as(staff, "select public.send_bid_change($1, 0, $2, $3, true, null)", [pkg, a.now, JSON.stringify(a.items)])).rejects.toThrow(/already sent/);
    const got = await as<{ name: string }>(staff, "select s.name from public.scope_change_receipts r join public.subs s on s.id = r.sub_id where change_id = $1 order by 1", [a.id]);
    expect(got.map((g) => g.name)).toEqual(["acme", "done", "nomail"]); // busy said no

    // Acme is on both packages: still one email. A repeat sends nothing.
    expect(await emailBidChanges([a.id, b.id], "https://jobs.example.com")).toEqual({ subs: 3, sent: 2 });
    expect((await emailBidChanges([a.id, b.id], "https://jobs.example.com")).sent).toBe(0);
    const mail = await q<{ to_email: string; subject: string; body: string }>("select to_email, subject, body from public.email_log where kind = 'bid_change' and status = 'sent' order by to_email");
    expect(mail.map((m) => [m.to_email, m.subject])).toEqual([["acme@x.test", "Changed: 2 bid packages at Duplex"], ["done@x.test", "Changed: Plumbing at Duplex"]]);
    expect(mail[1].body).toContain("- New file: Rev2.pdf (whole job)");
    expect(mail[1].body).toContain("Note: Island moved");
    expect(mail[1].body).toContain("My price stays the same");
    expect(mail[0].body).not.toContain("My price stays the same"); // no price in yet
  });

  it("shows each sub only their own notices and records when they open it", async () => {
    expect(await as(user.acme, "select id from public.scope_changes")).toHaveLength(2);
    expect(await as(user.busy, "select id from public.scope_changes")).toHaveLength(0);
    expect(await as(user.acme, "select sub_id from public.scope_change_receipts where sub_id <> $1", [sub.acme])).toHaveLength(0);
    await as(user.done, "select public.sub_open_scope($1)", [pkg]);
    const seen = await q<{ name: string }>("select s.name from public.scope_change_receipts r join public.subs s on s.id = r.sub_id where r.seen_at is not null");
    expect(seen).toEqual([{ name: "done" }]);
  });

  it("keeps subs from sending, skipping or forging notices", async () => {
    await expect(as(user.acme, "select public.send_bid_change($1, 1, '{}', '[{}]', true, null)", [pkg])).rejects.toThrow(/not found/);
    await expect(as(user.acme, "select public.skip_bid_change($1, '{}')", [pkg])).rejects.toThrow(/not found/);
    await expect(as(user.acme, "select * from public.bid_snapshots($1)", [job])).rejects.toThrow(/Not allowed/);
    await expect(as(user.acme, "update public.scope_change_receipts set seen_at = now()")).rejects.toThrow(/permission denied/);
    await expect(as(staff, "insert into public.scope_changes (scope_id, change_no, items, reprice) values ($1, 9, '[{}]', true)", [pkg])).rejects.toThrow(/permission denied/);
    await expect(as(user.late, "select public.confirm_bid($1, 1)", [pkg])).rejects.toThrow(/not found/);
  });

  it("marks the earlier price old until the sub keeps it, and a price sent from an old page stays old", async () => {
    expect((await bidOf("done")).change_no).toBe(0);
    await expect(as(user.done, "select public.confirm_bid($1, 0)", [pkg])).rejects.toThrow(/newer change/);
    await as(user.done, "select public.confirm_bid($1, 1)", [pkg]);
    expect(await bidOf("done")).toMatchObject({ change_no: 1, amount: 1000 });
    expect((await bidOf("done")).confirmed_at).not.toBeNull();
    await as(user.acme, "select public.submit_bid($1, 900, null, null, 0)", [pkg]);
    expect((await bidOf("acme")).change_no).toBe(0);
    // Nobody can claim plans that don't exist yet.
    await as(user.acme, "select public.submit_bid($1, 950, null, null, 99)", [pkg]);
    expect((await bidOf("acme")).change_no).toBe(1);
  });

  it("asks for the new checklist items before a price can stand", async () => {
    await as(staff, "insert into public.scope_items (scope_id, label) values ($1, 'Gas piping')", [pkg]);
    await send();
    await expect(as(user.done, "select public.confirm_bid($1, 2)", [pkg])).rejects.toThrow(/new items/);
  });

  it("a due date alone leaves prices good, and a skipped edit is never sent", async () => {
    await as(staff, "update public.scopes set bid_due = '2027-02-01' where id = $1", [pkg]);
    await send();
    const [s] = await q<{ change_no: number; reprice_no: number }>("select change_no, reprice_no from public.scopes where id = $1", [pkg]);
    expect(s).toEqual({ change_no: 3, reprice_no: 2 });
    await as(staff, "update public.scopes set description = 'Per plan.' where id = $1", [pkg]);
    await as(staff, "select public.skip_bid_change($1, $2)", [pkg, (await pending()).now]);
    expect((await pending()).items).toEqual([]);
    expect(await q("select 1 from public.scope_changes where scope_id = $1", [pkg])).toHaveLength(3);
  });

  it("remembers what bidders knew through a pull back, and a late invite starts from the new plans", async () => {
    await as(staff, "update public.scopes set status = 'draft' where id = $1", [pkg]);
    await doc("A2.pdf", pkg);
    await as(staff, "update public.scopes set status = 'bidding' where id = $1", [pkg]);
    expect((await pending()).items.map((i) => i.text)).toEqual(["New file: A2.pdf"]);
    await send();
    await as(staff, "insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [pkg, sub.late]);
    expect(await as(user.late, "select id from public.scope_changes")).toHaveLength(0);
    // First invite on a package that went out with nobody on it.
    const [solo] = await as<{ id: string }>(staff, "insert into public.scopes (project_id, title, status) values ($1, 'Roofing', 'bidding') returning id", [job]);
    await doc("R1.pdf", solo.id);
    await as(staff, "insert into public.scope_invites (scope_id, sub_id) values ($1, $2)", [solo.id, sub.late]);
    expect((await pending(solo.id)).items).toEqual([]);
  });
});
