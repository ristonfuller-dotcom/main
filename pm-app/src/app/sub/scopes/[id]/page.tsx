import { Fragment } from "react";
import Link from "next/link";
import { PaperworkRule } from "@/components/PaperworkBanner";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { date, money } from "@/lib/format";
import { BID_STATUS_LABEL } from "@/lib/subs";
import { ChangeList } from "@/components/BidChanges";
import { onOldPlans, type BidChange } from "@/lib/bid-changes";
import { bidIntent, keepBid, sendBid } from "../../actions";

export const metadata = { title: "Bid package" };

type Doc = { id: string; file_name: string; scope_id: string | null; created_at: string };

function FileList({ docs, fresh }: { docs: Doc[]; fresh?: Set<string> }) {
  return (
    <ul className="doc-list">
      {docs.map((d) => (
        <li key={d.id}>
          <a href={`/files/${d.id}`} target="_blank" rel="noopener noreferrer">📄 {d.file_name}</a>
          {fresh?.has(d.id) && <span className="badge open">New</span>}
          <span className="muted small"> · added {date(d.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function SubScopePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; sent?: string; intent?: string; kept?: string }>;
}) {
  const { id } = await params;
  const { error, sent, intent, kept } = await searchParams;
  const supabase = await createClient();
  const { data: scope } = await supabase.from("scopes").select("id, project_id, title, trade, description, bid_due, status, reprice_no").eq("id", id).maybeSingle();
  if (!scope) notFound();
  // Let the office know this sub opened the package.
  await supabase.rpc("sub_open_scope", { p_scope_id: id });
  const [{ data: bid }, { data: jobs }, { data: docs }, { data: items }, { data: invite }, { data: changeRows }] = await Promise.all([
    supabase.from("sub_bids").select("id, amount, notes, exclusions, status, submitted_at, change_no, confirmed_at").eq("scope_id", id).maybeSingle(),
    supabase.rpc("sub_projects"),
    supabase.from("documents").select("id, file_name, scope_id, created_at").eq("project_id", scope.project_id as string).eq("doc_kind", "bid_doc").order("created_at"),
    supabase.from("scope_items").select("id, label, is_alternate").eq("scope_id", id).order("sort"),
    supabase.from("scope_invites").select("response, response_note").eq("scope_id", id).maybeSingle(),
    supabase.from("scope_changes").select("id, scope_id, change_no, items, note, reprice, sent_at").eq("scope_id", id).order("change_no", { ascending: false }),
  ]);
  const { data: myAnswers } = bid
    ? await supabase.from("bid_item_answers").select("item_id, answer, amount, note").eq("bid_id", bid.id as string)
    : { data: [] as { item_id: string; answer: string; amount: number | null; note: string | null }[] };
  const answerOf = new Map((myAnswers ?? []).map((a) => [a.item_id as string, a]));
  const checklist = (items ?? []) as { id: string; label: string; is_alternate: boolean }[];
  const response = (invite?.response as string | null) ?? null;
  const { data: myFiles } = bid
    ? await supabase.from("documents").select("id, file_name, scope_id, created_at").eq("sub_bid_id", bid.id as string).eq("doc_kind", "bid").order("created_at")
    : { data: [] };
  const job = ((jobs as { id: string; name: string; address: string | null; square_feet?: number | null }[] | null) ?? []).find((j) => j.id === scope.project_id);
  const all = (docs ?? []) as Doc[];
  const packageDocs = all.filter((d) => d.scope_id === id);
  const jobDocs = all.filter((d) => !d.scope_id);
  const canBid = scope.status === "bidding";
  const won = bid?.status === "awarded";
  const changes = (changeRows ?? []) as BidChange[];
  const fresh = new Set(changes.flatMap((c) => c.items.map((i) => i.doc_id)).filter((x): x is string => !!x));
  // The latest notice on this page. It goes with the price, so we know which plans it's for.
  const changeNo = changes[0]?.change_no ?? 0;
  // A sub invited later never got the older notices: their page already had the new plans.
  const pricedOn = Math.max(changeNo, Number(scope.reprice_no));
  const oldPrice = !!bid && canBid && onOldPlans(bid as { status: string; change_no: number }, scope.reprice_no as number);
  const unanswered = checklist.filter((i) => !answerOf.has(i.id)).length;

  return (
    <>
      <div className="crumbs"><Link href="/sub/bids">Bids</Link></div>
      <h1>{scope.title as string}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {job?.name}
        {job?.address ? ` · ${job.address}` : ""}
        {scope.bid_due ? <> · <strong>Bids due {date(scope.bid_due as string)}</strong></> : null}
      </p>
      {error && <p className="error">{error}</p>}
      {sent && <p className="success">Your bid was sent. You can change it until the job is awarded.</p>}
      {won && <p className="success">You got this job. Your contract is under Jobs (and on Home). Please open it and sign it.</p>}
      {intent === "will_bid" && <p className="success">Thanks, we&apos;ll look for your bid.</p>}
      {intent === "wont_bid" && <p className="success">Thanks for letting us know. You won&apos;t get reminders for this one.</p>}

      {kept && !oldPrice && <p className="success">Thanks. Your price stays at {money(bid?.amount as number)} on the new plans.</p>}

      {canBid && changes.length > 0 && (
        <section className="card" style={oldPrice ? { borderColor: "var(--gold)", borderWidth: 3 } : undefined}>
          <h2 style={{ marginTop: 0 }}>What changed</h2>
          {changes.map((c) => (
            <div key={c.id} style={{ marginBottom: "0.5rem" }}>
              <strong className="small">{date(c.sent_at)}</strong>
              <ChangeList items={c.items} />
              {c.note && <p style={{ margin: "0.25rem 0", whiteSpace: "pre-wrap" }}>{c.note}</p>}
            </div>
          ))}
          {oldPrice && (
            <>
              <p style={{ marginBottom: "0.5rem" }}><strong>Your {money(bid!.amount as number)} price is from before this change.</strong> Does it still work?</p>
              <div className="row">
                {unanswered === 0 ? (
                  <form action={keepBid}>
                    <input type="hidden" name="scope_id" value={id} />
                    <input type="hidden" name="change_no" value={pricedOn} />
                    <button className="btn primary">My price stays the same</button>
                  </form>
                ) : (
                  <span className="small">The checklist has {unanswered} item{unanswered === 1 ? "" : "s"} to answer first.</span>
                )}
                <a className={`btn${unanswered ? " primary" : ""}`} href="#bid">{unanswered ? "Answer and update my bid" : "Change my price"}</a>
              </div>
            </>
          )}
        </section>
      )}

      {canBid && !bid && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Will you bid this?</h2>
          {response === "wont_bid" ? (
            <p style={{ marginTop: 0 }}>You said you&apos;re not bidding this one.{invite?.response_note ? ` (${invite.response_note as string})` : ""} Changed your mind? Press I&apos;ll bid, or just send your bid below.</p>
          ) : response === "will_bid" ? (
            <p style={{ marginTop: 0 }}>You said you&apos;ll bid. Send it below when it&apos;s ready.</p>
          ) : (
            <p style={{ marginTop: 0 }}>Let us know either way, so we know who to wait for.</p>
          )}
          <div className="row">
            {response !== "will_bid" && (
              <form action={bidIntent}>
                <input type="hidden" name="scope_id" value={id} />
                <input type="hidden" name="response" value="will_bid" />
                <button className="btn primary">I&apos;ll bid</button>
              </form>
            )}
            {response !== "wont_bid" && (
              <form action={bidIntent} className="row">
                <input type="hidden" name="scope_id" value={id} />
                <input type="hidden" name="response" value="wont_bid" />
                <input name="note" placeholder="Why not? (optional)" aria-label="Why not" />
                <button className="btn">Not this time</button>
              </form>
            )}
          </div>
        </section>
      )}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>1. Look over the plans</h2>
        {packageDocs.length === 0 && jobDocs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No plans have been posted yet. Check back, or call us.</p>
        ) : (
          <>
            {packageDocs.length > 0 && (
              <>
                <h3 style={{ marginBottom: 4 }}>For this package</h3>
                <FileList docs={packageDocs} fresh={fresh} />
              </>
            )}
            {jobDocs.length > 0 && (
              <>
                <h3 style={{ marginBottom: 4 }}>Plans and specs for the whole job</h3>
                <FileList docs={jobDocs} fresh={fresh} />
              </>
            )}
            <p className="small muted" style={{ marginBottom: 0 }}>Click a file to open it. You can save or print it from there.</p>
          </>
        )}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>2. What&apos;s included</h2>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{(scope.description as string) || "Everything for this trade shown on the plans. Call us with questions."}</p>
      </section>

      {bid && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Your bid</h2>
          <p style={{ margin: 0 }}>
            <strong>{money(bid.amount as number)}</strong> · {BID_STATUS_LABEL[bid.status as string]} on {date(bid.submitted_at as string)}
          </p>
          {myFiles && myFiles.length > 0 && <FileList docs={myFiles as Doc[]} />}
        </section>
      )}

      {canBid ? (
        <form action={sendBid} className="card stack" id="bid">
          <h2 style={{ margin: 0 }}>3. {bid ? "Change your bid" : "Send your bid"}</h2>
          <input type="hidden" name="scope_id" value={id} />
          <input type="hidden" name="change_no" value={pricedOn} />
          {checklist.length > 0 && (
            <div className="stack">
              <div>
                <strong>Checklist</strong>
                <div className="small muted">For each item, tell us if it&apos;s in your price, not included, or priced separately. Every bid answers the same list.</div>
              </div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Item</th><th>In my price</th><th>Not included</th><th>Separate price</th></tr></thead>
                  <tbody>
                    {checklist.map((it, n) => {
                      const a = answerOf.get(it.id);
                      const showAlt = it.is_alternate && (n === 0 || !checklist[n - 1].is_alternate);
                      return (
                        <Fragment key={it.id}>
                          {showAlt && (
                            <tr><td colSpan={4} className="small muted"><strong>Alternates:</strong> optional add-ons. Price them if you can, or mark not included.</td></tr>
                          )}
                          <tr>
                            <td>{it.label}</td>
                            <td><input type="radio" name={`ans_${it.id}`} value="in" defaultChecked={a?.answer === "in"} aria-label={`${it.label}: in my price`} disabled={it.is_alternate} /></td>
                            <td><input type="radio" name={`ans_${it.id}`} value="out" defaultChecked={a?.answer === "out"} aria-label={`${it.label}: not included`} /></td>
                            <td className="row" style={{ flexWrap: "nowrap" }}>
                              <input type="radio" name={`ans_${it.id}`} value="price" defaultChecked={a?.answer === "price"} aria-label={`${it.label}: separate price`} />
                              <input name={`amt_${it.id}`} inputMode="decimal" placeholder="$" defaultValue={a?.amount != null ? Number(a.amount) : ""} style={{ width: 100 }} aria-label={`${it.label}: price`} />
                            </td>
                          </tr>
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className="form-grid">
            <label>
              {checklist.length ? "Total price (everything marked \u201cin my price\u201d)" : "Total price"}
              <input name="amount" inputMode="decimal" placeholder="$" required defaultValue={bid ? Number(bid.amount) : ""} />
            </label>
            <label>
              Your bid as a PDF (optional)
              <input type="file" name="file" accept="application/pdf,image/*" />
            </label>
            <label className="wide">
              Breakdown and notes (optional)
              <textarea name="notes" placeholder="What your price covers, any breakdown you want to show" defaultValue={(bid?.notes as string) ?? ""} />
            </label>
            <label className="wide">
              Not included (exclusions)
              <textarea name="exclusions" placeholder="Anything you're leaving out" defaultValue={(bid?.exclusions as string) ?? ""} />
            </label>
          </div>
          <div><button className="btn primary">{bid ? "Update my bid" : "Send my bid"}</button></div>
        </form>
      ) : (
        !won && <p className="muted">This package is no longer taking bids.</p>
      )}
      <PaperworkRule />
    </>
  );
}
