import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { BID_STATUS_LABEL, SCOPE_BADGE, SCOPE_STATUS_LABEL } from "@/lib/subs";
import { tradeMatches } from "@/lib/trades";
import { growthOf, inviteHint, loadScorecardData, scorecards } from "@/lib/scorecard";
import { awardBid, deleteScope, saveInvites, saveScope, setScopeStatus } from "../../../../subs/actions";
import { bidStillStands, deleteBidDoc, enterBidWithFile, inviteTrade, uploadBidDocs } from "../../../bid-actions";
import { ChangesSent, UntoldBar, type Receipt } from "@/components/BidChanges";
import { comparable, onOldPlans, type BidChange } from "@/lib/bid-changes";
import { pendingBidChanges } from "@/lib/bid-changes-load";
import { BidLeveling, ChecklistEditor, InviteTracker, type InviteRow } from "@/components/BidFollowUp";
import { ContractStatus } from "@/components/ContractDoc";
import type { ChecklistAnswer, ChecklistItem } from "@/lib/trades";

export const metadata = { title: "Bid package" };

type Bid = { id: string; sub_id: string; amount: number; notes: string | null; exclusions: string | null; status: string; submitted_at: string; change_no: number; confirmed_at: string | null };
type Doc = { id: string; file_name: string; sub_bid_id: string | null };

export default async function ScopePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; scopeId: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { id, scopeId } = await params;
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const [{ data: project }, { data: scope }] = await Promise.all([
    supabase.from("projects").select("id, name, square_feet").eq("id", id).maybeSingle(),
    supabase.from("scopes").select("*").eq("id", scopeId).eq("project_id", id).maybeSingle(),
  ]);
  if (!project || !scope) notFound();
  const [{ data: lines }, { data: subs }, { data: invites }, { data: bidRows }, { data: pkgDocs }, { data: jobDocs }] = await Promise.all([
    supabase.from("budget_lines").select("id, name, category, budgeted_cost").eq("project_id", id).order("sort"),
    supabase.from("subs").select("id, name, trade, email").order("name"),
    supabase.from("scope_invites").select("sub_id, sent_at, viewed_at, response, responded_at, response_note").eq("scope_id", scopeId),
    supabase.from("sub_bids").select("id, sub_id, amount, notes, exclusions, status, submitted_at, change_no, confirmed_at").eq("scope_id", scopeId).order("amount"),
    supabase.from("documents").select("id, file_name, sub_bid_id").eq("scope_id", scopeId).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("documents").select("id, file_name, sub_bid_id").eq("project_id", id).eq("doc_kind", "bid_doc").is("scope_id", null).order("created_at"),
  ]);
  const bids = (bidRows ?? []) as Bid[];
  const [{ data: bidDocs }, { data: itemRows }, { data: answerRows }, { data: mailRows }, { data: contractRows }, scData, { data: changeRows }, pending] = await Promise.all([
    bids.length
      ? supabase.from("documents").select("id, file_name, sub_bid_id").in("sub_bid_id", bids.map((b) => b.id))
      : Promise.resolve({ data: [] as Doc[] }),
    supabase.from("scope_items").select("id, label, is_alternate").eq("scope_id", scopeId).order("sort"),
    bids.length
      ? supabase.from("bid_item_answers").select("bid_id, item_id, answer, amount, note").in("bid_id", bids.map((b) => b.id))
      : Promise.resolve({ data: [] as ChecklistAnswer[] }),
    supabase.from("email_log").select("sub_id, created_at, status, dedupe_key").eq("project_id", id).order("created_at"),
    supabase.from("subcontracts").select("id, sub_id, title, amount, sign_required, signed_at, signed_name, signed_how, sent_at").eq("scope_id", scopeId),
    loadScorecardData(supabase),
    supabase.from("scope_changes").select("id, scope_id, change_no, items, note, reprice, sent_at").eq("scope_id", scopeId).order("change_no", { ascending: false }),
    scope.status === "bidding" ? pendingBidChanges(supabase, id) : Promise.resolve([]),
  ]);
  const changes = (changeRows ?? []) as BidChange[];
  const { data: receiptRows } = changes.length
    ? await supabase.from("scope_change_receipts").select("change_id, sub_id, seen_at").in("change_id", changes.map((c) => c.id))
    : { data: [] };
  const cards = new Map(scorecards(scData, todayLocal(), todayLocal(30)).map((c) => [c.sub.id, c]));
  const items = (itemRows ?? []) as ChecklistItem[];
  const answers = (answerRows ?? []) as ChecklistAnswer[];
  const lastMail = new Map<string, { at: string; status: string }>();
  for (const m of mailRows ?? []) {
    if (/^invite/.test(String(m.dedupe_key)) && String(m.dedupe_key).includes(scopeId) && m.sub_id) lastMail.set(m.sub_id as string, { at: m.created_at as string, status: m.status as string });
  }
  const invited = new Set((invites ?? []).map((i) => i.sub_id as string));
  const subInfo = new Map((subs ?? []).map((s) => [s.id as string, { name: s.name as string, email: (s.email as string | null) ?? null }]));
  const subName = new Map((subs ?? []).map((s) => [s.id as string, s.name as string]));
  const line = (lines ?? []).find((l) => l.id === scope.budget_line_id);
  const budget = line && Number(line.budgeted_cost) > 0 ? Number(line.budgeted_cost) : null;
  const status = scope.status as string;
  const open = status === "draft" || status === "bidding";
  const draft = status === "draft";
  const trade = (scope.trade as string | null) ?? null;
  // Best subs first (by scorecard), so the ones worth inviting are on top.
  const byScore = (a: { id: unknown; name: unknown }, b: { id: unknown; name: unknown }) =>
    (cards.get(b.id as string)?.score ?? -1) - (cards.get(a.id as string)?.score ?? -1) || String(a.name).localeCompare(String(b.name));
  const tradeSubs = (subs ?? []).filter((s) => tradeMatches(s.trade as string | null, trade ?? (scope.title as string))).sort(byScore);
  const otherSubs = (subs ?? []).filter((s) => !tradeSubs.includes(s));
  const repriceNo = Number(scope.reprice_no);
  const old = new Set(open ? bids.filter((b) => onOldPlans(b, repriceNo)).map((b) => b.id) : []);
  const lastReprice = changes.find((c) => c.reprice);
  // Prices from before a plan change don't count for the low bid once there's a newer one.
  const live = open ? comparable(bids, repriceNo) : bids.filter((b) => b.status !== "withdrawn");
  const low = live.length ? Math.min(...live.map((b) => Number(b.amount))) : null;
  const sf = Number(project.square_feet) || 0;
  const noBid = [...invited].filter((sid) => !bids.some((b) => b.sub_id === sid));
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
  const docList = (list: Doc[], removable: boolean) =>
    list.length ? (
      <ul className="doc-list">
        {list.map((d) => (
          <li key={d.id}>
            <a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">📄 {d.file_name}</a>
            {removable && (
              <form action={deleteBidDoc} style={{ display: "inline" }}>
                <input type="hidden" name="project_id" value={id} /><input type="hidden" name="scope_id" value={scopeId} /><input type="hidden" name="doc_id" value={d.id} />
                <button className="btn small danger" aria-label="Remove file">×</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    ) : null;
  const inviteBox = (s: { id: unknown; name: unknown; trade: unknown; email: unknown }) => (
    <label key={s.id as string} className="check small" style={{ minWidth: 220 }}>
      <input type="checkbox" name="sub_ids" value={s.id as string} defaultChecked={invited.has(s.id as string)} />
      <span>
        {s.name as string}
        {s.trade ? <span className="muted"> ({s.trade as string})</span> : null}
        {!s.email ? <span className="muted"> · no email</span> : null}
        {cards.get(s.id as string) && inviteHint(cards.get(s.id as string)!) ? (
          <span className="muted" style={{ display: "block" }} title="From their scorecard">{inviteHint(cards.get(s.id as string)!)}</span>
        ) : null}
      </span>
    </label>
  );

  return (
    <>
      <div className="crumbs">
        <Link href="/projects">Jobs</Link> / <Link href={`/projects/${id}`}>{project.name as string}</Link> /{" "}
        <Link href={`/projects/${id}/scopes`}>Bids</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{scope.title as string}</h1>
          <div className="row small muted">
            <span className={`badge ${SCOPE_BADGE[status]}`}>{SCOPE_STATUS_LABEL[status]}</span>
            {trade ? <span>Trade: {trade}</span> : null}
            {scope.bid_due ? <span>Bids due {date(scope.bid_due as string)}</span> : null}
            {budget ? <span>Budget {money(budget)}</span> : null}
          </div>
        </div>
        <div className="row">
          {status === "draft" && <Link className="btn primary" href={`/projects/${id}/scopes/send?pick=${scopeId}`}>Review and send</Link>}
          {status === "bidding" && statusButton("draft", "Pull back to draft")}
          {status === "awarded" && statusButton("closed", "Close package")}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      <UntoldBar projectId={id} pending={pending} scopeId={scopeId} />
      {status === "draft" && (
        <p className="notice">
          <strong>Draft: only you can see this.</strong> Fill it out in the steps below and press Save on each part. Nothing goes to subs until you
          press <strong>Review and send</strong> and confirm.
        </p>
      )}

      {draft ? (
        <>
        <details className="card" open={draft || (open && !scope.description)}>
          <summary>{draft ? <strong>1. What&apos;s included and due date</strong> : "Package details (what\u2019s included, due date)"}</summary>
          <form action={saveScope} className="stack" style={{ marginTop: "0.75rem" }}>
            {hidden}
            <div className="form-grid">
              <label>Name<input name="title" required defaultValue={scope.title as string} /></label>
              <label>Trade<input name="trade" defaultValue={trade ?? ""} placeholder="e.g. Plumbing" /></label>
              <label>Bids due<input name="bid_due" type="date" defaultValue={(scope.bid_due as string) ?? ""} /></label>
              <label>
                Budget line (optional)
                <select name="budget_line_id" defaultValue={(scope.budget_line_id as string) ?? ""} disabled={!open}>
                  <option value="">Match by trade when awarded</option>
                  {(lines ?? []).map((l) => (
                    <option key={l.id as string} value={l.id as string}>{(l.category as string) || (l.name as string)}</option>
                  ))}
                </select>
              </label>
              <label className="wide">
                What&apos;s included (subs see this)
                <textarea name="description" defaultValue={(scope.description as string) ?? ""} style={{ minHeight: "6rem" }} />
              </label>
            </div>
            {!open && <input type="hidden" name="budget_line_id" value={(scope.budget_line_id as string) ?? ""} />}
            <div><button className="btn primary">Save</button></div>
          </form>
        </details>
        <details className="card" open>
          <summary><strong>1b. Scope checklist</strong> <span className="small muted">({items.length} item{items.length === 1 ? "" : "s"})</span></summary>
          <div style={{ marginTop: "0.75rem" }}>
            <ChecklistEditor projectId={id} scopeId={scopeId} items={items} hasBids={bids.length > 0} open={open} />
          </div>
        </details>
        <div className="grid-2">
          <section className="card stack">
            <h2 style={{ margin: 0 }}>{draft ? "2. Scope of work and plans" : "Files subs see"}</h2>
            <div className="small muted">Your scope of work (SOW) or scope sheet for this trade. Only subs on this package see it:</div>
            {docList((pkgDocs ?? []) as Doc[], true) ?? <p className="small muted" style={{ margin: 0 }}>None.</p>}
            <form action={uploadBidDocs} className="row">
              <input type="hidden" name="project_id" value={id} /><input type="hidden" name="scope_id" value={scopeId} />
              <input type="file" name="files" multiple accept="application/pdf,image/jpeg,image/png" aria-label="Files for this package" />
              <button className="btn small">Upload</button>
            </form>
            <div className="small muted">Plus the whole job&apos;s plans{(jobDocs ?? []).length ? ":" : " (none uploaded yet)."}</div>
            {docList((jobDocs ?? []) as Doc[], false)}
            <Link className="small" href={`/projects/${id}/scopes`}>Add plans for the whole job</Link>
          </section>

          <section className="card stack">
            <h2 style={{ margin: 0 }}>{draft ? "3. Who gets it" : "Who\u2019s invited"}</h2>
            {(subs ?? []).length === 0 ? (
              <p className="muted">No subs yet. <Link href="/subs">Add your subs</Link> first, with their trade.</p>
            ) : (
              <>
                {tradeSubs.length > 0 && (
                  <form action={inviteTrade}>
                    {hidden}
                    <button className="btn small">Invite all {tradeSubs.length} {trade ?? ""} sub{tradeSubs.length === 1 ? "" : "s"}</button>
                  </form>
                )}
                <form action={saveInvites} className="stack">
                  {hidden}
                  {tradeSubs.length > 0 && <div className="trade-grid">{tradeSubs.map(inviteBox)}</div>}
                  {otherSubs.length > 0 && (
                    <details open={tradeSubs.length === 0}>
                      <summary className="small">Other subs ({otherSubs.length})</summary>
                      <div className="trade-grid" style={{ marginTop: 6 }}>{otherSubs.map(inviteBox)}</div>
                    </details>
                  )}
                  <div><button className="btn">Save invites</button></div>
                </form>
              </>
            )}
          </section>
        </div>

        <section className="card">
          <h2 style={{ marginTop: 0 }}>4. Review and send</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Nothing has gone out yet. When this package is filled out, review it and send it. You&apos;ll see exactly what each sub gets before anything goes out.
          </p>
          <Link className="btn primary" href={`/projects/${id}/scopes/send?pick=${scopeId}`}>Review and send</Link>
        </section>
        </>
      ) : (
        <>
        <h2>Bids</h2>
        <section className="card table-wrap">
          {bids.length === 0 ? (
            <p className="muted">No bids yet.{invited.size ? ` ${invited.size} sub${invited.size === 1 ? "" : "s"} invited.` : " Invite subs below."}</p>
          ) : (
            <>
            {old.size > 0 && (
              <p className="notice small" style={{ marginTop: 0 }}>
                <strong>{old.size} of {bids.length} price{bids.length === 1 ? " is" : "s are"} from before the {lastReprice ? date(lastReprice.sent_at).split(",")[0] : "last"} change.</strong>{" "}
                {live.every((b) => old.has(b.id)) ? "Wait for new prices before you compare." : "They're left out of the low bid until the sub keeps or changes their price."}
              </p>
            )}
            <table>
              <thead>
                <tr>
                  <th>Sub</th>
                  <th className="right">Price</th>
                  <th className="right">vs. low</th>
                  {sf ? <th className="right">$/sf</th> : null}
                  {budget != null && <th className="right">vs. budget</th>}
                  <th>What&apos;s in it</th>
                  <th>Their PDF</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {bids.map((b) => {
                  const files = ((bidDocs ?? []) as Doc[]).filter((d) => d.sub_bid_id === b.id);
                  const diff = low != null ? Number(b.amount) - low : 0;
                  return (
                    <tr key={b.id} className={b.status === "awarded" ? "awarded-row" : ""}>
                      <td>
                        <Link href={`/subs/${b.sub_id}`}>{subName.get(b.sub_id)}</Link>
                        <div className="small muted">{date(b.submitted_at)}</div>
                        {old.has(b.id) && <span className="badge declined">Old plans</span>}
                        {!old.has(b.id) && b.confirmed_at && <div className="small muted">Kept this price after the change, {date(b.confirmed_at)}</div>}
                        {(() => {
                          const c = cards.get(b.sub_id);
                          // Their other contracts only, so this package's own contract doesn't grade itself.
                          const g = c ? growthOf(c.contracts.filter((k) => k.scope_id !== scopeId)).growth : null;
                          if (!c || (c.grade == null && g == null)) return null;
                          return (
                            <div className="small muted" title="From their scorecard">
                              {c.grade ? <>Grade <strong>{c.grade}</strong></> : null}
                              {g != null ? `${c.grade ? " · " : ""}other contracts ended ${g >= 0 ? "+" : ""}${Math.round(g * 100)}% vs bid` : ""}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="right"><strong>{money(b.amount)}</strong></td>
                      <td className="right small">{old.has(b.id) ? <span className="muted">—</span> : diff === 0 ? <span className="badge signed">Low</span> : `+${money(diff)}`}</td>
                      {sf ? <td className="right small">{money(Number(b.amount) / sf)}</td> : null}
                      {budget != null && (
                        <td className="right small" style={{ color: Number(b.amount) > budget ? "var(--bad)" : "var(--good)" }}>
                          {Number(b.amount) > budget ? "+" : ""}{money(Number(b.amount) - budget)}
                        </td>
                      )}
                      <td className="small" style={{ maxWidth: 320 }}>
                        {b.notes ? <div style={{ whiteSpace: "pre-wrap" }}>{b.notes}</div> : null}
                        {b.exclusions ? <div style={{ whiteSpace: "pre-wrap" }}><strong>Excludes:</strong> {b.exclusions}</div> : null}
                      </td>
                      <td className="small">{files.map((d) => <div key={d.id}><a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">📄 {d.file_name}</a></div>)}</td>
                      <td>{BID_STATUS_LABEL[b.status]}</td>
                      <td>
                        {old.has(b.id) && (
                          <details>
                            <summary className="small nowrap">Old price…</summary>
                            <form action={bidStillStands} style={{ margin: "0.4rem 0" }}>
                              {hidden}
                              <input type="hidden" name="bid_id" value={b.id} />
                              <input type="hidden" name="change_no" value={Number(scope.change_no)} />
                              <button className="btn small">They said it still stands</button>
                            </form>
                            <form action={awardBid}>
                              {hidden}
                              <input type="hidden" name="bid_id" value={b.id} />
                              <input type="hidden" name="old_plans_ok" value="on" />
                              <button className="btn small">Award anyway</button>
                            </form>
                          </details>
                        )}
                        {open && b.status === "submitted" && !old.has(b.id) && (
                          <form action={awardBid}>
                            {hidden}
                            <input type="hidden" name="bid_id" value={b.id} />
                            <button className="btn small primary">Award</button>
                          </form>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </>
          )}
          {noBid.length > 0 && open && (
            <p className="small muted" style={{ marginBottom: 0 }}>No bid yet from: {noBid.map((sid) => subName.get(sid)).join(", ")}. See where each one stands below.</p>
          )}
          {open && (
            <p className="small muted" style={{ marginBottom: 0 }}>
              Awarding makes the bid this sub&apos;s contract and sets the job&apos;s {trade ?? "trade"} budget to it (if that line has no budget yet).
            </p>
          )}
          {open && (subs ?? []).length > 0 && (
            <details style={{ marginTop: "0.75rem" }}>
              <summary className="small">Type in a bid you got by phone or email</summary>
              <form action={enterBidWithFile} className="row" style={{ marginTop: "0.5rem" }}>
                {hidden}
                <select name="sub_id" aria-label="Sub" required defaultValue="">
                  <option value="" disabled>Sub…</option>
                  {(subs ?? []).map((s) => (
                    <option key={s.id as string} value={s.id as string}>{s.name as string}</option>
                  ))}
                </select>
                <input name="amount" inputMode="decimal" placeholder="Price" required style={{ width: 120 }} />
                <input name="notes" placeholder="What's included" />
                <input name="exclusions" placeholder="Exclusions" />
                <input name="file" type="file" accept="application/pdf,image/jpeg,image/png" aria-label="Their bid PDF" />
                <input type="hidden" name="change_no" value={Number(scope.change_no)} />
                {repriceNo > 0 ? (
                  <label className="check small"><input type="checkbox" name="new_plans" /> This price is on the new plans</label>
                ) : (
                  <input type="hidden" name="new_plans" value="on" />
                )}
                <button className="btn">Add bid</button>
              </form>
            </details>
          )}
        </section>

        {(contractRows ?? []).map((c) => (
          <ContractStatus key={c.id as string} contract={c as never} subName={subName.get(c.sub_id as string) ?? ""} projectId={id} back={`/projects/${id}/scopes/${scopeId}`} />
        ))}
        <BidLeveling items={items} bids={bids.filter((b) => b.status !== "withdrawn")} answers={answers} subName={subName} old={old} />
        <ChangesSent changes={changes} receipts={(receiptRows ?? []) as Receipt[]} subName={subName} />
        <InviteTracker
          projectId={id}
          scopeId={scopeId}
          invites={(invites ?? []) as InviteRow[]}
          bidSubIds={new Set(bids.map((b) => b.sub_id))}
          subs={subInfo}
          emails={lastMail}
          canResend={status === "bidding"}
        />
        <details className="card">
          <summary>Scope checklist ({items.length} item{items.length === 1 ? "" : "s"})</summary>
          <div style={{ marginTop: "0.75rem" }}>
            <ChecklistEditor projectId={id} scopeId={scopeId} items={items} hasBids={bids.length > 0} open={open} />
          </div>
        </details>
        <div className="grid-2">
          <section className="card stack">
            <h2 style={{ margin: 0 }}>{draft ? "2. Scope of work and plans" : "Files subs see"}</h2>
            <div className="small muted">Your scope of work (SOW) or scope sheet for this trade. Only subs on this package see it:</div>
            {docList((pkgDocs ?? []) as Doc[], true) ?? <p className="small muted" style={{ margin: 0 }}>None.</p>}
            <form action={uploadBidDocs} className="row">
              <input type="hidden" name="project_id" value={id} /><input type="hidden" name="scope_id" value={scopeId} />
              <input type="file" name="files" multiple accept="application/pdf,image/jpeg,image/png" aria-label="Files for this package" />
              <button className="btn small">Upload</button>
            </form>
            <div className="small muted">Plus the whole job&apos;s plans{(jobDocs ?? []).length ? ":" : " (none uploaded yet)."}</div>
            {docList((jobDocs ?? []) as Doc[], false)}
            <Link className="small" href={`/projects/${id}/scopes`}>Add plans for the whole job</Link>
          </section>

          <section className="card stack">
            <h2 style={{ margin: 0 }}>{draft ? "3. Who gets it" : "Who\u2019s invited"}</h2>
            {(subs ?? []).length === 0 ? (
              <p className="muted">No subs yet. <Link href="/subs">Add your subs</Link> first, with their trade.</p>
            ) : (
              <>
                {tradeSubs.length > 0 && (
                  <form action={inviteTrade}>
                    {hidden}
                    <button className="btn small">Invite all {tradeSubs.length} {trade ?? ""} sub{tradeSubs.length === 1 ? "" : "s"}</button>
                  </form>
                )}
                <form action={saveInvites} className="stack">
                  {hidden}
                  {tradeSubs.length > 0 && <div className="trade-grid">{tradeSubs.map(inviteBox)}</div>}
                  {otherSubs.length > 0 && (
                    <details open={tradeSubs.length === 0}>
                      <summary className="small">Other subs ({otherSubs.length})</summary>
                      <div className="trade-grid" style={{ marginTop: 6 }}>{otherSubs.map(inviteBox)}</div>
                    </details>
                  )}
                  <div><button className="btn">Save invites</button></div>
                </form>
              </>
            )}
          </section>
        </div>

        <details className="card" open={draft || (open && !scope.description)}>
          <summary>{draft ? <strong>1. What&apos;s included and due date</strong> : "Package details (what\u2019s included, due date)"}</summary>
          <form action={saveScope} className="stack" style={{ marginTop: "0.75rem" }}>
            {hidden}
            <div className="form-grid">
              <label>Name<input name="title" required defaultValue={scope.title as string} /></label>
              <label>Trade<input name="trade" defaultValue={trade ?? ""} placeholder="e.g. Plumbing" /></label>
              <label>Bids due<input name="bid_due" type="date" defaultValue={(scope.bid_due as string) ?? ""} /></label>
              <label>
                Budget line (optional)
                <select name="budget_line_id" defaultValue={(scope.budget_line_id as string) ?? ""} disabled={!open}>
                  <option value="">Match by trade when awarded</option>
                  {(lines ?? []).map((l) => (
                    <option key={l.id as string} value={l.id as string}>{(l.category as string) || (l.name as string)}</option>
                  ))}
                </select>
              </label>
              <label className="wide">
                What&apos;s included (subs see this)
                <textarea name="description" defaultValue={(scope.description as string) ?? ""} style={{ minHeight: "6rem" }} />
              </label>
            </div>
            {!open && <input type="hidden" name="budget_line_id" value={(scope.budget_line_id as string) ?? ""} />}
            <div><button className="btn primary">Save</button></div>
          </form>
        </details>
        </>
      )}
      {open && (
        <details className="card">
          <summary>Delete package</summary>
          <form action={deleteScope} style={{ marginTop: "0.75rem" }}>
            {hidden}
            <button className="btn danger">Delete this package and its bids</button>
          </form>
        </details>
      )}
    </>
  );
}
