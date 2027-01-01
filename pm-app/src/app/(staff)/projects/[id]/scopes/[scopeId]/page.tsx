import Link from "next/link";
import { notFound } from "next/navigation";
import { namesLine } from "@/lib/scope-map";
import { createClient } from "@/lib/supabase/server";
import { date, money, todayLocal } from "@/lib/format";
import { BID_STATUS_LABEL, SCOPE_BADGE, SCOPE_STATUS_LABEL } from "@/lib/subs";
import { PROVIDE_IDEAS, isOldStock, subIdeas, tradeMatches } from "@/lib/trades";
import { readScopeText, sameLines, startingScope } from "@/lib/scope-start";
import { loadEarlierPackages } from "@/lib/bid-package";
import { growthOf, inviteHint, loadScorecardData, scorecards } from "@/lib/scorecard";
import { awardBid, deleteScope, saveInvites, setScopeStatus } from "../../../../subs/actions";
import { deleteBidDoc, enterBidWithFile, inviteTrade, savePackage, uploadBidDocs } from "../../../bid-actions";
import { BidLeveling, InviteTracker, type InviteRow } from "@/components/BidFollowUp";
import { ScopeEditor } from "@/components/ScopeEditor";
import { ScopeSheet } from "@/components/ScopeSheet";
import { PastCosts } from "@/components/PastCosts";
import { pastCosts } from "@/lib/plan-history";
import { loadPastCosts } from "@/lib/plan-history-load";
import { ContractStatus } from "@/components/ContractDoc";
import type { ChecklistAnswer, ChecklistItem } from "@/lib/trades";

export const metadata = { title: "Bid package" };

type Bid = { id: string; sub_id: string; amount: number; notes: string | null; exclusions: string | null; status: string; submitted_at: string };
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
    supabase.from("projects").select("id, name, square_feet, project_type").eq("id", id).maybeSingle(),
    supabase.from("scopes").select("*").eq("id", scopeId).eq("project_id", id).maybeSingle(),
  ]);
  if (!project || !scope) notFound();
  const [{ data: lines }, { data: subs }, { data: invites }, { data: bidRows }, { data: pkgDocs }, { data: jobDocs }] = await Promise.all([
    supabase.from("budget_lines").select("id, name, category, budgeted_cost").eq("project_id", id).order("sort"),
    supabase.from("subs").select("id, name, trade, email").order("name"),
    supabase.from("scope_invites").select("sub_id, sent_at, viewed_at, response, responded_at, response_note").eq("scope_id", scopeId),
    supabase.from("sub_bids").select("id, sub_id, amount, notes, exclusions, status, submitted_at").eq("scope_id", scopeId).order("amount"),
    supabase.from("documents").select("id, file_name, sub_bid_id").eq("scope_id", scopeId).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("documents").select("id, file_name, sub_bid_id").eq("project_id", id).eq("doc_kind", "bid_doc").is("scope_id", null).order("created_at"),
  ]);
  const bids = (bidRows ?? []) as Bid[];
  const [{ data: bidDocs }, { data: itemRows }, { data: answerRows }, { data: mailRows }, { data: contractRows }, scData, pastJobs, earlier] = await Promise.all([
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
    // To hold the bids against. A draft has none yet.
    scope.status === "draft" ? Promise.resolve([]) : loadPastCosts(supabase, id),
    scope.status === "draft" ? loadEarlierPackages(supabase, id) : Promise.resolve([]),
  ]);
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
  const live = bids.filter((b) => b.status !== "withdrawn");
  const low = live.length ? Math.min(...live.map((b) => Number(b.amount))) : null;
  const sf = Number(project.square_feet) || 0;
  const noBid = [...invited].filter((sid) => !bids.some((b) => b.sub_id === sid));
  const hidden = (
    <>
      <input type="hidden" name="project_id" value={id} />
      <input type="hidden" name="id" value={scopeId} />
    </>
  );
  // Not "id": a field with that name hides the form's own id, and React then drops which button was pressed.
  const saveIds = (
    <>
      <input type="hidden" name="project_id" value={id} />
      <input type="hidden" name="scope_id" value={scopeId} />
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
            {/* On a draft it's all one form, so adding or removing a file never loses what's typed in the scope. */}
            {removable && draft && <button className="btn small danger" name="remove_doc" value={d.id} aria-label={`Remove ${d.file_name}`}>×</button>}
            {removable && !draft && (
              <form action={deleteBidDoc} style={{ display: "inline" }}>
                <input type="hidden" name="project_id" value={id} /><input type="hidden" name="scope_id" value={scopeId} /><input type="hidden" name="doc_id" value={d.id} />
                <button className="btn small danger" aria-label="Remove file">×</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    ) : null;
  const alreadySent = (invites ?? []).filter((i) => i.sent_at);
  const { notes, provided } = readScopeText(scope.description as string | null);
  const lines1 = items.filter((i) => !i.is_alternate).map((i) => i.label);
  const start = draft ? startingScope(trade ?? (scope.title as string), earlier) : null;
  // Only worth offering when it came from a job, or to clear out the list the app used to fill in by itself.
  const offer = start && (start.from || isOldStock(lines1)) && !(sameLines(lines1, start.lines) && sameLines(provided, start.provided)) ? start : null;
  const pdf = `/exports/scope/${scopeId}`;

  const sentTo = new Map(alreadySent.map((i) => [i.sub_id as string, i.sent_at as string]));
  const inviteBox = (s: { id: unknown; name: unknown; trade: unknown; email: unknown }) => (
    <label key={s.id as string} className="check small" style={{ minWidth: 220 }}>
      <input type="checkbox" name="sub_ids" value={s.id as string} defaultChecked={invited.has(s.id as string)} />
      <span>
        {s.name as string}
        {s.trade ? <span className="muted"> ({s.trade as string})</span> : null}
        {!s.email ? <span className="muted"> · no email</span> : null}
        {sentTo.has(s.id as string) ? <span className="good-text"> · sent {date(sentTo.get(s.id as string))}</span> : null}
        {cards.get(s.id as string) && inviteHint(cards.get(s.id as string)!) ? (
          <span className="muted" style={{ display: "block" }} title="From their scorecard">{inviteHint(cards.get(s.id as string)!)}</span>
        ) : null}
      </span>
    </label>
  );

  const filePick = (
    <>
      <input type="file" name="files" multiple accept="application/pdf,image/jpeg,image/png" aria-label="Plans and files" />
      <label className="check small"><input type="checkbox" name="only_this" /> Only this trade sees it</label>
    </>
  );
  const plansCard = (
    <>
      {(jobDocs ?? []).length === 0 ? (
        <p className="error" style={{ margin: 0 }}><strong>No plans on this job yet.</strong> Subs would get the scope with no drawings.</p>
      ) : (
        <>
          <div className="small muted">These go with every trade on this job by themselves:</div>
          {docList((jobDocs ?? []) as Doc[], false)}
        </>
      )}
      {(pkgDocs ?? []).length > 0 && (
        <>
          <div className="small muted">Only for this trade:</div>
          {docList((pkgDocs ?? []) as Doc[], true)}
        </>
      )}
      <details open={(jobDocs ?? []).length === 0}>
        <summary className="small">{(jobDocs ?? []).length ? "Add another file" : "Add the plans"}</summary>
        {draft ? (
          <div className="row" style={{ marginTop: "0.5rem" }}>
            {filePick}
            <button className="btn small" name="next" value="stay">Upload</button>
          </div>
        ) : (
          <form action={uploadBidDocs} className="row" style={{ marginTop: "0.5rem" }}>
            <input type="hidden" name="project_id" value={id} /><input type="hidden" name="scope_id" value={scopeId} />
            {filePick}
            <button className="btn small">Upload</button>
          </form>
        )}
      </details>
    </>
  );
  const editor = (
    <ScopeEditor
      key={`${scope.updated_at as string}`}
      lines={lines1}
      provided={provided}
      notes={notes}
      alternates={items.filter((i) => i.is_alternate).map((i) => i.label)}
      ideas={subIdeas(trade ?? (scope.title as string))}
      provideIdeas={PROVIDE_IDEAS}
      start={offer}
    />
  );
  const nameFields = (
    <details>
      <summary className="small">Name, trade and budget line</summary>
      <div className="form-grid" style={{ marginTop: "0.5rem" }}>
        <label>Name<input name="title" required defaultValue={scope.title as string} /></label>
        <label>Trade<input name="trade" defaultValue={trade ?? ""} placeholder="e.g. Plumbing" /></label>
        <label>
          Budget line
          <select name="budget_line_id" defaultValue={(scope.budget_line_id as string) ?? ""}>
            <option value="">Match by trade when awarded</option>
            {(lines ?? []).map((l) => (
              <option key={l.id as string} value={l.id as string}>{(l.category as string) || (l.name as string)}</option>
            ))}
          </select>
        </label>
      </div>
    </details>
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
          {status === "bidding" && statusButton("draft", "Pull back to draft")}
          {status === "awarded" && statusButton("closed", "Close package")}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {ok && <p className="success">{ok}</p>}
      {draft && (
        <p className="notice">
          {alreadySent.length > 0 ? (
            <><strong>You pulled this back.</strong> Already sent to {alreadySent.map((i) => `${subName.get(i.sub_id as string)} on ${date(i.sent_at as string)}`).join(", ")}. They can&apos;t see it until you send it again.</>
          ) : (
            <><strong>Not sent.</strong> Only you can see this.</>
          )}
        </p>
      )}

      {draft ? (
        <>
        <form action={savePackage} className="stack" style={{ gap: 0 }}>
          {/* What pressing Enter in a box does: a plain save, not the first button on the page. */}
          <button className="enter-saves" tabIndex={-1} aria-hidden="true">Save</button>
          <section className="card stack">
            <h2 style={{ margin: 0 }}>1. Plans</h2>
            {plansCard}
          </section>
          {saveIds}
          <input type="hidden" name="with_invites" value="1" />
          <section className="card stack">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0 }}>2. Scope of work</h2>
              <a className="btn small" href={pdf} target="_blank" rel="noopener noreferrer">See it as a PDF</a>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Write it here. Subs read it, print it and price it from their portal, so there&apos;s no scope PDF to make. Your next {trade ?? "job like this"} package starts from this one.
            </p>
            {editor}
          </section>
          <section className="card stack">
            <h2 style={{ margin: 0 }}>3. Who gets it, and when it&apos;s due</h2>
            <label style={{ maxWidth: 220 }}>Bids due<input name="bid_due" type="date" defaultValue={(scope.bid_due as string) ?? ""} /></label>
            {(subs ?? []).length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>No subs yet. <Link href="/subs">Add your subs</Link> first, with their trade.</p>
            ) : (
              <>
                {tradeSubs.length > 0 && <div className="trade-grid">{tradeSubs.map(inviteBox)}</div>}
                {otherSubs.length > 0 && (
                  <details open={tradeSubs.length === 0}>
                    <summary className="small">Other subs ({otherSubs.length})</summary>
                    <div className="trade-grid" style={{ marginTop: 6 }}>{otherSubs.map(inviteBox)}</div>
                  </details>
                )}
              </>
            )}
            {nameFields}
          </section>
          <section className="card">
            <div className="row">
              <button className="btn primary" name="next" value="send">Save and review to send</button>
              <button className="btn">Save</button>
              <span className="small muted">Neither one sends it. You confirm on the next page.</span>
            </div>
          </section>
        </form>
        </>
      ) : (
        <>
        <h2>Bids</h2>
        <section className="card table-wrap">
          {bids.length === 0 ? (
            <p className="muted">No bids yet.{invited.size ? ` ${invited.size} sub${invited.size === 1 ? "" : "s"} invited.` : " Invite subs below."}</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Sub</th>
                  <th className="right">Price</th>
                  <th className="right">vs. low</th>
                  {sf ? <th className="right">$/sf</th> : null}
                  {budget != null && <th className="right">vs. budget</th>}
                  <th>Left out or priced separately</th>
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
                      <td className="right small">{diff === 0 ? <span className="badge signed">Low</span> : `+${money(diff)}`}</td>
                      {sf ? <td className="right small">{money(Number(b.amount) / sf)}</td> : null}
                      {budget != null && (
                        <td className="right small" style={{ color: Number(b.amount) > budget ? "var(--bad)" : "var(--good)" }}>
                          {Number(b.amount) > budget ? "+" : ""}{money(Number(b.amount) - budget)}
                        </td>
                      )}
                      <td className="small" style={{ maxWidth: 320 }}>
                        {b.exclusions ? <div className="left-out">{b.exclusions}</div> : <div className="muted">{files.length ? "Nothing listed. Check their PDF." : "Nothing listed"}</div>}
                        {(() => {
                          const hit = items.filter((i) => !i.is_alternate && namesLine(b.exclusions, i.label));
                          return hit.length ? <div style={{ color: "var(--bad)" }}><strong>On your scope:</strong> {hit.map((i) => i.label).join(", ")}</div> : null;
                        })()}
                        {b.notes ? <div style={{ whiteSpace: "pre-wrap" }}><strong>Notes:</strong> {b.notes}</div> : null}
                      </td>
                      <td className="small">{files.map((d) => <div key={d.id}><a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">📄 {d.file_name}</a></div>)}</td>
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
                  );
                })}
              </tbody>
            </table>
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
                <input name="notes" placeholder="Notes" />
                <input name="exclusions" placeholder="Left out" />
                <input name="file" type="file" accept="application/pdf,image/jpeg,image/png" aria-label="Their bid PDF" />
                <button className="btn">Add bid</button>
              </form>
            </details>
          )}
          <div style={{ marginTop: "0.75rem" }}>
            <PastCosts costs={pastCosts(trade ?? (scope.title as string), pastJobs, (project.project_type as string | null) ?? null)} />
          </div>
        </section>

        {(contractRows ?? []).map((c) => (
          <ContractStatus key={c.id as string} contract={c as never} subName={subName.get(c.sub_id as string) ?? ""} projectId={id} back={`/projects/${id}/scopes/${scopeId}`} />
        ))}
        <BidLeveling items={items} bids={bids.filter((b) => b.status !== "withdrawn")} answers={answers} subName={subName} />
        <InviteTracker
          projectId={id}
          scopeId={scopeId}
          invites={(invites ?? []) as InviteRow[]}
          bidSubIds={new Set(bids.map((b) => b.sub_id))}
          subs={subInfo}
          emails={lastMail}
          canResend={status === "bidding"}
        />
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Scope of work</h2>
          <ScopeSheet description={scope.description as string | null} items={items} pdf={pdf} />
          {open && (
            <details style={{ marginTop: "0.75rem" }}>
              <summary className="small">Change the scope or due date</summary>
              <form action={savePackage} className="stack" style={{ marginTop: "0.75rem" }}>
                {saveIds}
                {bids.length > 0 && (
                  <p className="small notice" style={{ margin: 0 }}>Subs already bid on this scope. If you change it, send it to them again so they can update their price.</p>
                )}
                {editor}
                <label style={{ maxWidth: 220 }}>Bids due<input name="bid_due" type="date" defaultValue={(scope.bid_due as string) ?? ""} /></label>
                {nameFields}
                <div><button className="btn primary">Save</button></div>
              </form>
            </details>
          )}
        </section>
        <div className="grid-2">
          <section className="card stack">
            <h2 style={{ margin: 0 }}>Plans and files</h2>
            {plansCard}
          </section>

          {open && (
          <section className="card stack">
            <h2 style={{ margin: 0 }}>Who&apos;s invited</h2>
            {(subs ?? []).length === 0 ? (
              <p className="muted">No subs yet. <Link href="/subs">Add your subs</Link> first, with their trade.</p>
            ) : (
              <>
                {tradeSubs.some((t) => !invited.has(t.id as string)) && (
                  <form action={inviteTrade}>
                    {hidden}
                    <button className="btn small">Send to all {tradeSubs.length} {trade ?? ""} sub{tradeSubs.length === 1 ? "" : "s"}</button>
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
                  <div className="row">
                    <button className="btn">Save invites</button>
                    <span className="small muted">Newly ticked subs are emailed right away. Nobody is emailed twice.</span>
                  </div>
                </form>
              </>
            )}
          </section>
          )}
        </div>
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
