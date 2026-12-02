import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL, SCOPE_BADGE, SCOPE_STATUS_LABEL } from "@/lib/subs";
import { awardBid, deleteScope, enterBid, saveInvites, saveScope, setScopeStatus } from "../../../../subs/actions";

export const metadata = { title: "Scope of work" };

type Bid = { id: string; sub_id: string; amount: number; notes: string | null; status: string; submitted_at: string };

export default async function ScopePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; scopeId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id, scopeId } = await params;
  const { error } = await searchParams;
  const supabase = await createClient();
  const [{ data: project }, { data: scope }] = await Promise.all([
    supabase.from("projects").select("id, name").eq("id", id).maybeSingle(),
    supabase.from("scopes").select("*").eq("id", scopeId).eq("project_id", id).maybeSingle(),
  ]);
  if (!project || !scope) notFound();
  const [{ data: lines }, { data: subs }, { data: invites }, { data: bidRows }] = await Promise.all([
    supabase.from("budget_lines").select("id, name, category, budgeted_cost").eq("project_id", id).order("sort"),
    supabase.from("subs").select("id, name, trade, email").order("name"),
    supabase.from("scope_invites").select("sub_id").eq("scope_id", scopeId),
    supabase.from("sub_bids").select("id, sub_id, amount, notes, status, submitted_at").eq("scope_id", scopeId).order("amount"),
  ]);
  const invited = new Set((invites ?? []).map((i) => i.sub_id as string));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const bids = (bidRows ?? []) as Bid[];
  const line = (lines ?? []).find((l) => l.id === scope.budget_line_id);
  const budget = line ? Number(line.budgeted_cost) : null;
  const status = scope.status as string;
  const open = status === "draft" || status === "bidding";
  const hidden = (
    <>
      <input type="hidden" name="project_id" value={id} />
      <input type="hidden" name="id" value={scopeId} />
    </>
  );
  const statusButton = (to: string, label: string, primary = false) => (
    <form action={setScopeStatus}>
      {hidden}
      <input type="hidden" name="to" value={to} />
      <button className={`btn${primary ? " primary" : ""}`}>{label}</button>
    </form>
  );

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Projects</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> /{" "}
        <Link href={`/projects/${id}/scopes`}>Subs and scopes</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{scope.title as string}</h1>
          <div className="row small muted">
            <span className={`badge ${SCOPE_BADGE[status]}`}>{SCOPE_STATUS_LABEL[status]}</span>
            {scope.bid_due ? <span>Bids due {date(scope.bid_due as string)}</span> : null}
            {line ? <span>Budget line: {(line.category as string) || (line.name as string)} {money(budget)}</span> : null}
          </div>
        </div>
        <div className="row">
          {status === "draft" && statusButton("bidding", "Open for bids", true)}
          {status === "bidding" && statusButton("draft", "Back to draft")}
          {status === "awarded" && statusButton("closed", "Close scope")}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {status === "draft" && (
        <p className="notice">Invited subs see this scope once you press <strong>Open for bids</strong>.</p>
      )}

      <h2>Bids</h2>
      <section className="card table-wrap">
        {bids.length === 0 ? (
          <p className="muted">No bids yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Sub</th>
                <th className="right">Price</th>
                {budget != null && <th className="right">vs. budget</th>}
                <th>Notes</th>
                <th>Received</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {bids.map((b) => (
                <tr key={b.id}>
                  <td><Link href={`/subs/${b.sub_id}`}>{subName.get(b.sub_id)}</Link></td>
                  <td className="right">{money(b.amount)}</td>
                  {budget != null && (
                    <td className="right" style={{ color: Number(b.amount) > budget ? "var(--bad)" : "var(--good)" }}>
                      {money(Number(b.amount) - budget)}
                    </td>
                  )}
                  <td className="small">{b.notes ?? ""}</td>
                  <td className="nowrap small">{date(b.submitted_at)}</td>
                  <td>{BID_STATUS_LABEL[b.status]}</td>
                  <td>
                    {open && b.status === "submitted" && (
                      <form action={awardBid}>
                        {hidden}
                        <input type="hidden" name="bid_id" value={b.id} />
                        <button className="btn small primary">Award</button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {open && (subs ?? []).length > 0 && (
          <details style={{ marginTop: "0.75rem" }}>
            <summary className="small">Type in a bid you got by phone or email</summary>
            <form action={enterBid} className="row" style={{ marginTop: "0.5rem" }}>
              {hidden}
              <select name="sub_id" aria-label="Sub" required defaultValue="">
                <option value="" disabled>Sub…</option>
                {(subs ?? []).map((s) => (
                  <option key={s.id as string} value={s.id as string}>{s.name as string}</option>
                ))}
              </select>
              <input name="amount" inputMode="decimal" placeholder="Price" required style={{ width: 120 }} />
              <input name="notes" placeholder="Notes" />
              <button className="btn">Add bid</button>
            </form>
          </details>
        )}
      </section>

      <h2>Invite subs</h2>
      <section className="card">
        {(subs ?? []).length === 0 ? (
          <p className="muted">
            No subs yet. <Link href="/subs">Add your subs</Link> first.
          </p>
        ) : (
          <form action={saveInvites} className="stack">
            {hidden}
            <div className="row">
              {(subs ?? []).map((s) => (
                <label key={s.id as string} className="row small" style={{ flexDirection: "row", fontWeight: 400, minWidth: 220 }}>
                  <input type="checkbox" name="sub_ids" value={s.id as string} defaultChecked={invited.has(s.id as string)} />
                  {s.name as string}
                  {s.trade ? <span className="muted">({s.trade as string})</span> : null}
                  {!s.email ? <span className="muted">· no email, can&apos;t log in</span> : null}
                </label>
              ))}
            </div>
            <div><button className="btn">Save invites</button></div>
          </form>
        )}
      </section>

      <details className="card" open={open && !scope.description}>
        <summary>Scope details</summary>
        <form action={saveScope} className="stack" style={{ marginTop: "0.75rem" }}>
          {hidden}
          <div className="form-grid">
            <label>Name<input name="title" required defaultValue={scope.title as string} /></label>
            <label>
              Budget line
              <select name="budget_line_id" defaultValue={(scope.budget_line_id as string) ?? ""} disabled={!open}>
                <option value="">None</option>
                {(lines ?? []).map((l) => (
                  <option key={l.id as string} value={l.id as string}>{(l.category as string) || (l.name as string)}</option>
                ))}
              </select>
            </label>
            <label>Bids due<input name="bid_due" type="date" defaultValue={(scope.bid_due as string) ?? ""} /></label>
            <label className="wide">
              What&apos;s included
              <textarea name="description" defaultValue={(scope.description as string) ?? ""} style={{ minHeight: "6rem" }} />
            </label>
          </div>
          {!open && <input type="hidden" name="budget_line_id" value={(scope.budget_line_id as string) ?? ""} />}
          <div><button className="btn primary">Save scope</button></div>
        </form>
      </details>
      {open && (
        <details className="card">
          <summary>Delete scope</summary>
          <form action={deleteScope} style={{ marginTop: "0.75rem" }}>
            {hidden}
            <button className="btn danger">Delete this scope and its bids</button>
          </form>
        </details>
      )}
    </>
  );
}
